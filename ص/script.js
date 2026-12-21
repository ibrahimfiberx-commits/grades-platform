// ================= تهيئة التخزين النظيف بدون بيانات تجريبية =================
const emptyData = {
    subjects: [],
    grades: [],
    studentPassports: {} // يربط الاسم الرباعي الموحد بالرمز العشوائي الثابت وحالة استلامه
};

const LOCKED_STUDENT_DEVICE_KEY = 'lockedStudentDeviceSessionV1';

const DEFAULT_HEADER_LABELS = {
    studentName: '👤 الاسم الرباعي',
    studentCode: '🔑 رمز الدخول',
    score: '💯 الدرجة',
    evaluation: '🏅 التقدير',
    note: '💬 ملاحظات',
    actions: '⚙️ الإجراءات'
};

const PLATFORM_FIELD_EMOJIS = [
    '🧩', '💯', '📊', '📈', '📝', '📚', '📖', '🎓',
    '🧑‍🏫', '👨‍🏫', '🪪', '🔑', '🛡️', '🔐', '🏆', '🏅',
    '🌟', '🎯', '✅', '❌', '⚠️', '📌', '📋', '📜',
    '💬', '🔍', '📥', '📤', '🚀', '✨', '🔬', '💻',
    '🧮', '📐', '🧪', '⏱️', '📅', '👥', '🎨', '⚡'
];

localStorage.removeItem('gradesSystemData');
localStorage.removeItem('gradesSystemDataV2');

let appData = JSON.parse(localStorage.getItem('gradesSystemDataClean')) || JSON.parse(JSON.stringify(emptyData));
if (!appData.studentPassports) appData.studentPassports = {};

let currentSubjectId = null;
let pendingStudentResult = null;
let activeStudentSession = null;
let selectedStudentSubjectFilter = null;
let selectedGradeIndices = new Set();
let customPromptResolver = null;

// ================= مزامنة قاعدة بيانات مشتركة (Firebase Realtime Database) =================
const CLOUD_DB_CONFIG = {
    apiKey: 'AIzaSyBkrxLDXmBUCEWIi6HaNVDUy-lvJQWs0ew',
    authDomain: 'grades-platform.firebaseapp.com',
    databaseURL: 'https://grades-platform-default-rtdb.europe-west1.firebasedatabase.app',
    projectId: 'grades-platform',
    storageBucket: 'grades-platform.firebasestorage.app',
    messagingSenderId: '923673937628',
    appId: '1:923673937628:web:bb2f2668e5533fa25cd619',
    measurementId: 'G-GQ6QMXR5Z2'
};

const CLOUD_DATA_PATH = 'gradesPortal/v1/appData';
let cloudDbRef = null;
let isApplyingCloudSnapshot = false;
let hasReceivedCloudSnapshot = false;

function normalizeCloudAppData(remoteData) {
    if (!remoteData || typeof remoteData !== 'object') return null;

    const subjects = Array.isArray(remoteData.subjects)
        ? remoteData.subjects
        : (remoteData.subjects && typeof remoteData.subjects === 'object' ? Object.values(remoteData.subjects) : []);

    const grades = Array.isArray(remoteData.grades)
        ? remoteData.grades
        : (remoteData.grades && typeof remoteData.grades === 'object' ? Object.values(remoteData.grades) : []);

    const studentPassports = remoteData.studentPassports && typeof remoteData.studentPassports === 'object'
        ? remoteData.studentPassports
        : {};

    return { subjects, grades, studentPassports };
}

function initCloudDatabaseSync() {
    if (!window.firebase || !CLOUD_DB_CONFIG.databaseURL) return;

    if (!firebase.apps.length) {
        firebase.initializeApp(CLOUD_DB_CONFIG);
    }

    cloudDbRef = firebase.database().ref(CLOUD_DATA_PATH);

    cloudDbRef.on('value', (snapshot) => {
        const remoteData = normalizeCloudAppData(snapshot.val());
        hasReceivedCloudSnapshot = true;

        if (!remoteData) {
            const hasLocalData = (appData.subjects && appData.subjects.length > 0) || (appData.grades && appData.grades.length > 0);
            if (hasLocalData) {
                cloudDbRef.set(appData).catch(() => {});
            }
            return;
        }

        isApplyingCloudSnapshot = true;
        appData = remoteData;
        localStorage.setItem('gradesSystemDataClean', JSON.stringify(appData));
        isApplyingCloudSnapshot = false;

        populateSubjectDropdown();

        if (currentSubjectId && document.getElementById('teacherDashboardView')?.classList.contains('active')) {
            const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
            loadTeacherDashboard(query);
        }

        if (activeStudentSession && document.getElementById('studentResultView')?.classList.contains('active')) {
            const passport = ensureStudentPassport(activeStudentSession.studentName, false);
            renderStudentResult(activeStudentSession.studentName, passport.code || activeStudentSession.code);
        }
    });
}

// ================= تهيئة التطبيق عند التحميل =================
document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    restoreTeacherPortalVisibility();
    populateSubjectDropdown();
    setupEventListeners();
    bindColorPickers(document);
    initPlatformEmojiPicker();
    initPromptEmojiPicker();
    restoreLockedStudentDeviceSession();
    initCloudDatabaseSync();
});

function saveData() {
    localStorage.setItem('gradesSystemDataClean', JSON.stringify(appData));
    if (!isApplyingCloudSnapshot && cloudDbRef) {
        cloudDbRef.set(appData).catch(() => {
            showToast('⚠️ تعذر رفع التحديث إلى السحابة؛ تم الحفظ محلياً.');
        });
    }
}

function ensureSubjectHeaderConfig(subject) {
    if (!subject.headerLabels || typeof subject.headerLabels !== 'object') {
        subject.headerLabels = { ...DEFAULT_HEADER_LABELS };
    } else {
        Object.keys(DEFAULT_HEADER_LABELS).forEach(key => {
            if (!subject.headerLabels[key]) {
                subject.headerLabels[key] = DEFAULT_HEADER_LABELS[key];
            }
        });
    }

    if (!Array.isArray(subject.hiddenDefaultColumns)) {
        subject.hiddenDefaultColumns = [];
    }

    const parsedMax = Number(subject.maxScore);
    if (!subject.maxScore || Number.isNaN(parsedMax) || parsedMax <= 0) {
        subject.maxScore = 100;
    }
}

function getSubjectMaxScore(subject) {
    if (!subject) return 100;
    const m = Number(subject.maxScore);
    return (!Number.isNaN(m) && m > 0) ? m : 100;
}

function updateSubjectScoreScale(newMaxVal) {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject) return;
    const parsed = Number(newMaxVal);
    if (Number.isNaN(parsed) || parsed <= 0) return;

    subject.maxScore = parsed;
    saveData();

    const maxSpan = document.getElementById('modalScoreMaxSpan');
    const scoreInput = document.getElementById('modalStudentScore');
    if (maxSpan) maxSpan.textContent = parsed;
    if (scoreInput) scoreInput.setAttribute('max', String(parsed));

    const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
    loadTeacherDashboard(query);
}

// ================= نافذة إدخال مخصصة متناسقة مع واجهة المنصة + اختيار الإيموجي =================
function initPromptEmojiPicker() {
    const pickerBtn = document.getElementById('promptEmojiPickerBtn');
    const pickerBox = document.getElementById('promptEmojiPickerBox');
    const hiddenInput = document.getElementById('promptSelectedEmojiInput');
    const manualInput = document.getElementById('promptManualEmojiInput');
    if (!pickerBtn || !pickerBox || !hiddenInput) return;

    pickerBox.innerHTML = PLATFORM_FIELD_EMOJIS.map(emoji => `
        <button type="button" class="emoji-choice-btn ${hiddenInput.value === emoji ? 'active' : ''}" data-emoji="${emoji}" title="${emoji}">${emoji}</button>
    `).join('');

    pickerBtn.onclick = () => {
        pickerBox.classList.toggle('show');
    };

    pickerBox.querySelectorAll('.emoji-choice-btn').forEach(btn => {
        btn.onclick = () => {
            const chosen = btn.getAttribute('data-emoji') || '🧩';
            hiddenInput.value = chosen;
            pickerBtn.textContent = chosen;
            if (manualInput) manualInput.value = chosen;
            pickerBox.querySelectorAll('.emoji-choice-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            pickerBox.classList.remove('show');
        };
    });

    if (manualInput) {
        manualInput.addEventListener('input', () => {
            const val = manualInput.value.trim();
            if (val) {
                hiddenInput.value = val;
                pickerBtn.textContent = val;
            }
        });
    }
}

function openCustomPrompt({ title = '✏️ تعديل الحقل', label = 'أدخل الاسم الجديد للحقل:', value = '', emoji = null, allowEmoji = false }) {
    return new Promise(resolve => {
        customPromptResolver = resolve;
        const modal = document.getElementById('customPromptModal');
        const titleEl = document.getElementById('customPromptTitle');
        const labelEl = document.getElementById('customPromptLabel');
        const inputEl = document.getElementById('customPromptInput');
        const emojiGroup = document.getElementById('customPromptEmojiGroup');
        const hiddenEmoji = document.getElementById('promptSelectedEmojiInput');
        const pickerBtn = document.getElementById('promptEmojiPickerBtn');
        const manualEmoji = document.getElementById('promptManualEmojiInput');
        const pickerBox = document.getElementById('promptEmojiPickerBox');

        if (titleEl) titleEl.textContent = title;
        if (labelEl) labelEl.textContent = label;
        if (inputEl) inputEl.value = value;

        if (emojiGroup) {
            emojiGroup.style.display = allowEmoji ? 'block' : 'none';
            const initialEmoji = emoji || '🧩';
            if (hiddenEmoji) hiddenEmoji.value = initialEmoji;
            if (pickerBtn) pickerBtn.textContent = initialEmoji;
            if (manualEmoji) manualEmoji.value = initialEmoji;
            if (pickerBox) pickerBox.classList.remove('show');
        }

        modal.classList.add('show');
        setTimeout(() => {
            if (inputEl) {
                inputEl.focus();
                inputEl.select();
            }
        }, 60);
    });
}

function closeCustomPromptModal(result) {
    const modal = document.getElementById('customPromptModal');
    const emojiGroup = document.getElementById('customPromptEmojiGroup');
    const hiddenEmoji = document.getElementById('promptSelectedEmojiInput');
    const chosenEmoji = (emojiGroup && emojiGroup.style.display !== 'none' && hiddenEmoji)
        ? hiddenEmoji.value.trim()
        : null;

    if (modal) modal.classList.remove('show');
    const resolver = customPromptResolver;
    customPromptResolver = null;

    if (!resolver) return;
    if (result === null) {
        resolver(null);
    } else if (chosenEmoji !== null) {
        resolver({ value: result, emoji: chosenEmoji });
    } else {
        resolver(result);
    }
}

// ================= اختيار الإيموجي المرتبط بفكرة المنصة للحقول =================
function initPlatformEmojiPicker() {
    const pickerBtn = document.getElementById('fieldEmojiPickerBtn');
    const pickerBox = document.getElementById('platformEmojiPickerBox');
    const hiddenInput = document.getElementById('selectedFieldEmojiInput');
    if (!pickerBtn || !pickerBox || !hiddenInput) return;

    pickerBox.innerHTML = PLATFORM_FIELD_EMOJIS.map(emoji => `
        <button type="button" class="emoji-choice-btn ${hiddenInput.value === emoji ? 'active' : ''}" data-emoji="${emoji}" title="${emoji}">${emoji}</button>
    `).join('');

    pickerBtn.onclick = () => {
        pickerBox.classList.toggle('show');
    };

    pickerBox.querySelectorAll('.emoji-choice-btn').forEach(btn => {
        btn.onclick = () => {
            const chosen = btn.getAttribute('data-emoji') || '🧩';
            hiddenInput.value = chosen;
            pickerBtn.textContent = chosen;
            pickerBox.querySelectorAll('.emoji-choice-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            pickerBox.classList.remove('show');
        };
    });
}

function resetFieldEmojiSelection(emoji = '🧩') {
    const hiddenInput = document.getElementById('selectedFieldEmojiInput');
    const pickerBtn = document.getElementById('fieldEmojiPickerBtn');
    const pickerBox = document.getElementById('platformEmojiPickerBox');
    if (hiddenInput) hiddenInput.value = emoji;
    if (pickerBtn) pickerBtn.textContent = emoji;
    if (pickerBox) {
        pickerBox.classList.remove('show');
        pickerBox.querySelectorAll('.emoji-choice-btn').forEach(b => {
            b.classList.toggle('active', b.getAttribute('data-emoji') === emoji);
        });
    }
}

async function editCustomFieldEmoji(fieldId) {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject || !Array.isArray(subject.customFields)) return;
    const field = subject.customFields.find(f => f.id === fieldId);
    if (!field) return;

    const updatedEmoji = await openCustomPrompt({
        title: '🎭 تعديل إيموجي الحقل',
        label: `أدخل الإيموجي الجديد لحقل "${field.name}":`,
        value: field.emoji || '🧩',
        emoji: field.emoji || '🧩',
        allowEmoji: true
    });
    if (updatedEmoji === null) return;
    const cleanEmoji = typeof updatedEmoji === 'object'
        ? String(updatedEmoji.emoji || updatedEmoji.value || '').trim()
        : String(updatedEmoji).trim();
    if (!cleanEmoji) {
        showToast('⚠️ يرجى إدخال إيموجي صحيح.');
        return;
    }

    field.emoji = cleanEmoji;
    saveData();
    renderCustomFieldsList();
    const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
    loadTeacherDashboard(query);
    showToast(`${cleanEmoji} تم تحديث إيموجي الحقل "${field.name}"`);
}

// ================= توحيد الاسم الرباعي وتوليد رمز عشوائي ثابت بصيغة مثل ak@#cd =================
function normalizeFullName(name) {
    return String(name || '')
        .replace(/[\u064B-\u065F\u0670]/g, '')
        .replace(/[إأآا]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function generateMixedSymbolPassword() {
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    const symbols = ['@#', '#@', '!$', '@!', '%#', '&@'];
    const usedCodes = new Set(
        Object.values(appData.studentPassports || {}).map(p => String(p.code || '').trim())
    );

    let candidate = '';
    do {
        const p1 = letters.charAt(Math.floor(Math.random() * letters.length)) +
                   letters.charAt(Math.floor(Math.random() * letters.length));
        const sym = symbols[Math.floor(Math.random() * symbols.length)];
        const p2 = letters.charAt(Math.floor(Math.random() * letters.length)) +
                   letters.charAt(Math.floor(Math.random() * letters.length));
        candidate = `${p1}${sym}${p2}`;
    } while (usedCodes.has(candidate));

    return candidate;
}

function ensureStudentPassport(studentName, markIssued = false, customCode = null) {
    const norm = normalizeFullName(studentName);
    if (!norm) return { code: generateMixedSymbolPassword(), issued: false };

    const cleanedCustom = customCode !== null && customCode !== undefined ? String(customCode).trim() : '';

    if (!appData.studentPassports[norm]) {
        appData.studentPassports[norm] = {
            name: String(studentName).replace(/\s+/g, ' ').trim(),
            code: cleanedCustom || generateMixedSymbolPassword(),
            issued: Boolean(markIssued)
        };
    } else {
        if (cleanedCustom) {
            appData.studentPassports[norm].code = cleanedCustom;
        }
        if (markIssued) {
            appData.studentPassports[norm].issued = true;
        }
    }

    const fixedCode = appData.studentPassports[norm].code;
    appData.grades.forEach(g => {
        if (normalizeFullName(g.studentName) === norm) {
            g.studentCode = fixedCode;
        }
    });

    if (activeStudentSession && activeStudentSession.normalizedName === norm && activeStudentSession.code !== fixedCode) {
        activeStudentSession.code = fixedCode;
        localStorage.setItem(LOCKED_STUDENT_DEVICE_KEY, JSON.stringify(activeStudentSession));
    }

    return {
        code: fixedCode,
        issued: Boolean(appData.studentPassports[norm].issued)
    };
}

function refreshStudentFirstTimeState(studentName) {
    const norm = normalizeFullName(studentName);
    if (!norm) return;

    const cleanName = String(studentName).replace(/\s+/g, ' ').trim();
    const freshCode = generateMixedSymbolPassword();

    appData.studentPassports[norm] = {
        name: cleanName,
        code: freshCode,
        issued: false
    };

    appData.grades.forEach(g => {
        if (normalizeFullName(g.studentName) === norm) {
            g.studentCode = freshCode;
        }
    });

    if (activeStudentSession && activeStudentSession.normalizedName === norm) {
        localStorage.removeItem(LOCKED_STUDENT_DEVICE_KEY);
        activeStudentSession = null;
    }

    saveData();
    const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
    loadTeacherDashboard(query);
    showToast(`🔄 تم ريفرش (${cleanName}) ليدخل كأول مرة | الرمز الجديد: ${freshCode}`);
}

function isStudentFirstTimeEntry(studentName) {
    const norm = normalizeFullName(studentName);
    if (!norm) return false;

    const passport = appData.studentPassports[norm];
    if (passport && passport.issued) {
        return false;
    }

    return true;
}

function copyTextToClipboard(text) {
    const value = String(text || '').trim();
    if (!value || value === '-') return;

    if (navigator.clipboard && window.isSecureContext && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(value).then(() => {
            showToast(`📋 تم النسخ: ${value}`);
        }).catch(() => {
            fallbackCopyText(value);
        });
    } else {
        fallbackCopyText(value);
    }
}

function fallbackCopyText(value) {
    try {
        const tempInput = document.createElement('textarea');
        tempInput.value = value;
        tempInput.setAttribute('readonly', '');
        tempInput.style.position = 'fixed';
        tempInput.style.opacity = '0';
        document.body.appendChild(tempInput);
        tempInput.select();
        document.execCommand('copy');
        document.body.removeChild(tempInput);
        showToast(`📋 تم النسخ: ${value}`);
    } catch (err) {
        showToast(`🔑 القيمة: ${value}`);
    }
}

// ================= الوضع الليلي والنهاري الثابت =================
function initTheme() {
    const savedTheme = localStorage.getItem('theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);
    updateThemeEmoji(savedTheme);
}

document.getElementById('themeToggle').addEventListener('click', () => {
    const currentTheme = document.documentElement.getAttribute('data-theme');
    const newTheme = currentTheme === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', newTheme);
    localStorage.setItem('theme', newTheme);
    updateThemeEmoji(newTheme);
    showToast(newTheme === 'dark' ? '🌙 تم تفعيل الوضع الليلي' : '☀️ تم تفعيل الوضع النهاري');
});

function updateThemeEmoji(theme) {
    const emojiEl = document.getElementById('themeEmoji');
    if (emojiEl) {
        emojiEl.textContent = theme === 'dark' ? '☀️' : '🌙';
    }
}

// ================= تثبيت الطالب وتسجيل الخروج =================
function lockStudentToCurrentDevice(studentName, code) {
    const norm = normalizeFullName(studentName);
    const payload = {
        studentName: String(studentName).replace(/\s+/g, ' ').trim(),
        normalizedName: norm,
        code: String(code).trim()
    };
    localStorage.setItem(LOCKED_STUDENT_DEVICE_KEY, JSON.stringify(payload));
    activeStudentSession = payload;
}

function logoutStudentSession() {
    localStorage.removeItem(LOCKED_STUDENT_DEVICE_KEY);
    activeStudentSession = null;
    pendingStudentResult = null;
    selectedStudentSubjectFilter = null;

    const nameInput = document.getElementById('studentNameInput');
    const codeInput = document.getElementById('studentSecretCodeInput');
    if (nameInput) nameInput.value = '';
    if (codeInput) codeInput.value = '';
    updateStudentSecretCodeFieldVisibility('');

    switchView('studentLoginView', { bypassDeviceLock: true });
    showToast('👋 تم تسجيل خروجك بنجاح');
}

function restoreLockedStudentDeviceSession() {
    try {
        const raw = localStorage.getItem(LOCKED_STUDENT_DEVICE_KEY);
        if (!raw) return;
        const saved = JSON.parse(raw);
        if (!saved || !saved.normalizedName) return;

        const passport = ensureStudentPassport(saved.studentName, true);
        const code = passport.code || saved.code;
        activeStudentSession = {
            studentName: saved.studentName,
            normalizedName: saved.normalizedName,
            code
        };
        saveData();

        selectedStudentSubjectFilter = null;
        renderStudentResult(activeStudentSession.studentName, activeStudentSession.code);
        switchView('studentResultView', { bypassDeviceLock: true });
    } catch (e) {
        // تجاهل خطأ القراءة
    }
}

function handleLogoClick() {
    goHome();
}

// ================= التنقل بين الواجهات ومنع طباعة الطالب =================
function switchView(viewId, options = {}) {
    document.querySelectorAll('.view').forEach(view => view.classList.remove('active'));
    document.getElementById(viewId).classList.add('active');

    if (viewId === 'studentResultView') {
        document.body.classList.add('student-printing-blocked');
    } else {
        document.body.classList.remove('student-printing-blocked');
    }

    if (viewId === 'studentLoginView') {
        updateStudentSecretCodeFieldVisibility(document.getElementById('studentNameInput').value);
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function goHome() {
    currentSubjectId = null;
    switchView('homeView');
}

function updateStudentSecretCodeFieldVisibility(nameText) {
    const codeGroup = document.getElementById('studentSecretCodeGroup');
    const codeInput = document.getElementById('studentSecretCodeInput');
    const hintEl = document.getElementById('studentNameHint');
    if (!codeGroup || !codeInput) return;

    const norm = normalizeFullName(nameText);
    if (!norm) {
        codeGroup.style.display = 'none';
        codeInput.required = false;
        codeInput.value = '';
        if (hintEl) hintEl.textContent = '✨ لأول مرة: سيتم توليد رمز خاص لك واحفظه جيداً للدخول لاحقاً.';
        return;
    }

    const firstTime = isStudentFirstTimeEntry(nameText);
    if (!firstTime) {
        codeGroup.style.display = 'block';
        codeInput.required = true;
        if (hintEl) hintEl.textContent = '🔑 لديك رمز سابق؛ أدخل الرمز الخاص بك للدخول.';
    } else {
        codeGroup.style.display = 'none';
        codeInput.required = false;
        codeInput.value = '';
        if (hintEl) hintEl.textContent = '🎲 أول دخول لك: سيتم توليد رمز عشوائي ثابت لك الآن لتنسخه وتحفظه.';
    }
}

document.addEventListener('keydown', (e) => {
    const isStudentResultActive = document.getElementById('studentResultView').classList.contains('active');
    if (isStudentResultActive && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        showToast('🚫 الطباعة غير متاحة للطالب؛ المشاهدة فقط.');
    }
});

// ================= تفعيل أزرار اختيار الألوان =================
function bindColorPickers(container) {
    container.querySelectorAll('.color-picker').forEach(picker => {
        const targetInputId = picker.getAttribute('data-target');
        const targetInput = document.getElementById(targetInputId);

        picker.querySelectorAll('.color-dot').forEach(dot => {
            dot.onclick = () => {
                picker.querySelectorAll('.color-dot').forEach(d => d.classList.remove('active'));
                dot.classList.add('active');

                const selectedColor = dot.getAttribute('data-val');
                picker.setAttribute('data-color', selectedColor);

                if (targetInput) {
                    targetInput.classList.remove('text-color-default', 'text-color-red', 'text-color-yellow', 'text-color-green');
                    targetInput.classList.add(`text-color-${selectedColor}`);
                }
            };
        });
    });
}

function setPickerColor(targetInputId, color = 'default') {
    const picker = document.querySelector(`.color-picker[data-target="${targetInputId}"]`);
    const input = document.getElementById(targetInputId);
    if (!picker || !input) return;

    picker.setAttribute('data-color', color);
    picker.querySelectorAll('.color-dot').forEach(dot => {
        dot.classList.toggle('active', dot.getAttribute('data-val') === color);
    });

    input.classList.remove('text-color-default', 'text-color-red', 'text-color-yellow', 'text-color-green');
    input.classList.add(`text-color-${color}`);
}

// ================= الأحداث الرئيسية =================
function setupEventListeners() {
    document.getElementById('customPromptForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const val = document.getElementById('customPromptInput').value;
        closeCustomPromptModal(val);
    });

    document.getElementById('studentNameInput').addEventListener('input', (e) => {
        updateStudentSecretCodeFieldVisibility(e.target.value);
    });

    document.getElementById('studentLoginForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const cleanName = document.getElementById('studentNameInput').value.replace(/\s+/g, ' ').trim();
        const norm = normalizeFullName(cleanName);
        const enteredCode = document.getElementById('studentSecretCodeInput').value.trim();

        if (!norm) return;

        const firstTime = isStudentFirstTimeEntry(cleanName);

        if (!firstTime) {
            const passport = ensureStudentPassport(cleanName, true);
            updateStudentSecretCodeFieldVisibility(cleanName);

            if (!enteredCode) {
                showToast('🔑 أدخل رمز الدخول الخاص بك للدخول.');
                document.getElementById('studentSecretCodeInput').focus();
                return;
            }

            if (enteredCode !== passport.code) {
                showToast('🚫 رمز الدخول غير صحيح لهذا الاسم الرباعي!');
                document.getElementById('studentSecretCodeInput').select();
                return;
            }

            saveData();
            lockStudentToCurrentDevice(passport.name || cleanName, passport.code);
            selectedStudentSubjectFilter = null;
            renderStudentResult(activeStudentSession.studentName, activeStudentSession.code);
            switchView('studentResultView', { bypassDeviceLock: true });
            showToast('🎉 تم الدخول وتثبيت جلستك على هذا الجهاز');
            return;
        }

        const passport = ensureStudentPassport(cleanName, true);

        const hasAnyGrade = appData.grades.some(g => normalizeFullName(g.studentName) === norm);
        if (!hasAnyGrade) {
            appData.grades.push({
                subjectId: appData.subjects[0] ? appData.subjects[0].id : 'general',
                studentName: cleanName,
                studentCode: passport.code,
                score: 0,
                note: 'بانتظار رصد الدرجة من التدريسي',
                noteColor: 'default',
                customValues: {}
            });
        }

        saveData();
        lockStudentToCurrentDevice(cleanName, passport.code);

        pendingStudentResult = {
            name: cleanName,
            code: passport.code
        };

        document.getElementById('generatedStudentCodeDisplay').textContent = passport.code;
        document.getElementById('studentSecretCodeInput').value = '';
        updateStudentSecretCodeFieldVisibility(cleanName);
        document.getElementById('studentCodeNoticeModal').classList.add('show');
    });

    // دخول التدريسي
    document.getElementById('teacherLoginForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const subId = document.getElementById('subjectSelect').value;
        if (!subId) {
            showToast('📚 يرجى إنشاء مادة جديدة أولاً.');
            return;
        }
        const code = document.getElementById('subjectCodeInput').value.trim();

        const subject = appData.subjects.find(s => s.id === subId);
        if (!subject || subject.code !== code) {
            showToast('🚫 الرمز السري للمادة غير صحيح!');
            return;
        }

        currentSubjectId = subId;
        selectedGradeIndices.clear();
        document.getElementById('subjectCodeInput').value = '';
        loadTeacherDashboard();
        switchView('teacherDashboardView');
        showToast(`👋 مرحباً بك في لوحة إدارة ${subject.name}`);
    });

    // حفظ الدرجة (إغلاق أو متابعة للطالب التالي)
    document.getElementById('gradeForm').addEventListener('submit', (e) => {
        e.preventDefault();
        saveGrade(false);
    });

    // إضافة حقل مخصص جديد للمادة مع الإيموجي ونسبة الدرجة (من كم؟)
    document.getElementById('addCustomFieldForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const fieldName = document.getElementById('newFieldNameInput').value.trim();
        const chosenEmoji = (document.getElementById('selectedFieldEmojiInput')?.value || '🧩').trim();
        const maxValRaw = document.getElementById('newFieldMaxInput')?.value;
        const parsedMax = maxValRaw && Number(maxValRaw) > 0 ? Number(maxValRaw) : null;
        if (!fieldName) return;

        const subject = appData.subjects.find(s => s.id === currentSubjectId);
        if (!subject.customFields) subject.customFields = [];

        const newFieldId = 'field_' + Date.now();
        subject.customFields.push({ id: newFieldId, name: fieldName, emoji: chosenEmoji, maxScore: parsedMax });
        
        saveData();
        document.getElementById('newFieldNameInput').value = '';
        if (document.getElementById('newFieldMaxInput')) document.getElementById('newFieldMaxInput').value = '';
        resetFieldEmojiSelection('🧩');
        renderCustomFieldsList();
        loadTeacherDashboard();
        showToast(`${chosenEmoji} تمت إضافة حقل "${fieldName}" بنجاح`);
    });

    // إضافة مادة جديدة
    document.getElementById('newSubjectForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const name = document.getElementById('newSubName').value.trim();
        const teacher = document.getElementById('newSubTeacher').value.trim();
        const maxScore = Number(document.getElementById('newSubMaxScore')?.value) > 0
            ? Number(document.getElementById('newSubMaxScore').value)
            : 100;
        const code = document.getElementById('newSubCode').value.trim();

        const newId = 'sub_' + Date.now();
        appData.subjects.push({
            id: newId,
            name,
            teacher,
            maxScore,
            code,
            customFields: [],
            headerLabels: { ...DEFAULT_HEADER_LABELS },
            hiddenDefaultColumns: []
        });
        saveData();
        populateSubjectDropdown();
        
        closeModal('newSubjectModal');
        document.getElementById('newSubjectForm').reset();
        if (document.getElementById('newSubMaxScore')) document.getElementById('newSubMaxScore').value = '100';
        
        currentSubjectId = newId;
        selectedGradeIndices.clear();
        loadTeacherDashboard();
        switchView('teacherDashboardView');
        showToast('🎉 تم إنشاء المادة والدخول بنجاح!');
    });

    // تعديل بيانات المادة ورمزها ونسبتها
    document.getElementById('editSubjectForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const subject = appData.subjects.find(s => s.id === currentSubjectId);
        if (!subject) return;

        const newName = document.getElementById('editSubName').value.trim();
        const newTeacher = document.getElementById('editSubTeacher').value.trim();
        const newMax = Number(document.getElementById('editSubMaxScore')?.value) > 0
            ? Number(document.getElementById('editSubMaxScore').value)
            : 100;
        const newCode = document.getElementById('editSubCode').value.trim();

        if (!newName || !newTeacher || !newCode) {
            showToast('⚠️ يرجى ملء جميع حقول المادة.');
            return;
        }

        subject.name = newName;
        subject.teacher = newTeacher;
        subject.maxScore = newMax;
        subject.code = newCode;

        saveData();
        populateSubjectDropdown();
        closeModal('editSubjectModal');
        const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
        loadTeacherDashboard(query);
        showToast('✏️ تم تحديث بيانات المادة ورمزها بنجاح');
    });

    // البحث في جدول التدريسي
    document.getElementById('teacherSearchInput').addEventListener('input', (e) => {
        loadTeacherDashboard(e.target.value.trim().toLowerCase());
    });
}

function openEditSubjectModal() {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject) return;
    ensureSubjectHeaderConfig(subject);

    document.getElementById('editSubName').value = subject.name || '';
    document.getElementById('editSubTeacher').value = subject.teacher || '';
    document.getElementById('editSubMaxScore').value = getSubjectMaxScore(subject);
    document.getElementById('editSubCode').value = subject.code || '';
    document.getElementById('editSubjectModal').classList.add('show');
}

function deleteCurrentSubject() {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject) return;

    if (confirm(`هل أنت متأكد من حذف مادة "${subject.name}" وجميع درجاتها نهائياً؟`)) {
        appData.subjects = appData.subjects.filter(s => s.id !== currentSubjectId);
        appData.grades = appData.grades.filter(g => g.subjectId !== currentSubjectId);
        selectedGradeIndices.clear();
        currentSubjectId = null;
        saveData();
        populateSubjectDropdown();
        switchView('teacherLoginView');
        showToast(`🗑️ تم حذف مادة "${subject.name}" بنجاح`);
    }
}

function continueToStudentResult() {
    closeModal('studentCodeNoticeModal');
    const target = pendingStudentResult || activeStudentSession;
    if (target) {
        selectedStudentSubjectFilter = null;
        renderStudentResult(target.studentName || target.name, target.code);
        pendingStudentResult = null;
        switchView('studentResultView', { bypassDeviceLock: true });
    }
}

// ================= حفظ الدرجة مع دعم تعديل الرمز السري للطالب =================
function saveGrade(keepOpenForNext = false) {
    const form = document.getElementById('gradeForm');
    if (!form.reportValidity()) return;

    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    ensureSubjectHeaderConfig(subject);
    const hiddenCols = new Set(subject.hiddenDefaultColumns || []);
    const showScoreInput = !hiddenCols.has('score');

    const editIdx = parseInt(document.getElementById('editGradeIndex').value);
    const studentName = document.getElementById('modalStudentName').value.replace(/\s+/g, ' ').trim();
    const enteredCode = document.getElementById('modalStudentCode').value.trim();
    const rawScoreVal = document.getElementById('modalStudentScore').value;
    const score = showScoreInput && rawScoreVal !== '' ? parseFloat(rawScoreVal) : 0;
    const note = document.getElementById('modalStudentNote').value.trim();
    const noteColor = document.querySelector('.color-picker[data-target="modalStudentNote"]').getAttribute('data-color') || 'default';

    const existingForStudent = appData.grades.find(
        g => normalizeFullName(g.studentName) === normalizeFullName(studentName)
    );
    const fallbackCode = enteredCode || (editIdx !== -1 && appData.grades[editIdx] ? appData.grades[editIdx].studentCode : '') || (existingForStudent ? existingForStudent.studentCode : '');
    const passport = ensureStudentPassport(studentName, false, fallbackCode);
    const studentCode = passport.code;

    const customValues = {};
    (subject.customFields || []).forEach(field => {
        const inputEl = document.getElementById(`custom_input_${field.id}`);
        const pickerEl = document.querySelector(`.color-picker[data-target="custom_input_${field.id}"]`);
        if (inputEl) {
            customValues[field.id] = {
                value: inputEl.value.trim(),
                color: pickerEl ? pickerEl.getAttribute('data-color') : 'default'
            };
        }
    });

    const gradeObj = {
        subjectId: currentSubjectId,
        studentName,
        studentCode,
        score,
        note,
        noteColor,
        customValues
    };

    if (editIdx === -1) {
        const existingIdx = appData.grades.findIndex(
            g => g.subjectId === currentSubjectId && normalizeFullName(g.studentName) === normalizeFullName(studentName)
        );
        if (existingIdx !== -1) {
            appData.grades[existingIdx] = gradeObj;
            showToast(`🔄 تم تحديث درجة (${studentName}) | الرمز: ${studentCode}`);
        } else {
            appData.grades.push(gradeObj);
            showToast(`✅ تمت إضافة (${studentName}) | الرمز: ${studentCode}`);
        }
    } else {
        appData.grades[editIdx] = gradeObj;
        showToast('✏️ تم تعديل الدرجة والرمز بنجاح');
    }

    ensureStudentPassport(studentName, false, studentCode);
    saveData();
    loadTeacherDashboard();

    if (keepOpenForNext) {
        document.getElementById('editGradeIndex').value = '-1';
        document.getElementById('modalStudentCode').value = '';
        document.getElementById('modalStudentName').value = '';
        document.getElementById('modalStudentScore').value = '';
        document.getElementById('modalStudentNote').value = '';
        setPickerColor('modalStudentNote', 'default');
        buildDynamicFieldsInputs({});
        setTimeout(() => document.getElementById('modalStudentName').focus(), 50);
    } else {
        closeModal('gradeModal');
    }
}

// ================= عرض كشف درجات الطالب: اختيار المادة يعرض درجة المادة المختارة فقط =================
function computeFallbackScoreFromCustomValues(customValues, customFields) {
    if (!customValues || typeof customValues !== 'object') return null;

    let sumFieldScore = null;
    let totalNumeric = 0;
    let hasNumeric = false;

    (customFields || []).forEach(field => {
        const entry = customValues[field.id];
        if (!entry || entry.value === undefined || entry.value === '') return;
        const num = Number(String(entry.value).replace(/[٪%]/g, '').trim());
        if (Number.isNaN(num)) return;

        const fieldNameLower = String(field.name || '').toLowerCase();
        if (fieldNameLower.includes('sum')) {
            sumFieldScore = num;
        }
        totalNumeric += num;
        hasNumeric = true;
    });

    if (sumFieldScore !== null) return sumFieldScore;
    return hasNumeric ? totalNumeric : null;
}

function renderStudentResult(name, code) {
    const norm = normalizeFullName(name);
    const passportCode = ensureStudentPassport(name, false).code || code;

    document.getElementById('resStudentName').textContent = name;
    document.getElementById('resStudentCode').textContent = passportCode;

    const allSubjectsEntries = [];
    const matchedRecordIndexes = new Set();

    appData.subjects.forEach(sub => {
        ensureSubjectHeaderConfig(sub);
        const recIdx = appData.grades.findIndex(
            g => normalizeFullName(g.studentName) === norm && g.subjectId === sub.id
        );
        const rec = recIdx !== -1 ? appData.grades[recIdx] : null;
        if (recIdx !== -1) matchedRecordIndexes.add(recIdx);

        const customFields = sub.customFields || [];
        const customValues = rec ? (rec.customValues || {}) : {};
        const fallbackScore = computeFallbackScoreFromCustomValues(customValues, customFields);
        const rawScore = rec ? Number(rec.score || 0) : 0;
        const effectiveScore = (rawScore > 0 || fallbackScore === null) ? rawScore : fallbackScore;

        allSubjectsEntries.push({
            subjectId: sub.id,
            subjectName: sub.name,
            teacherName: sub.teacher,
            maxScore: getSubjectMaxScore(sub),
            customFields,
            hiddenDefaultColumns: sub.hiddenDefaultColumns || [],
            headerLabels: sub.headerLabels || { ...DEFAULT_HEADER_LABELS },
            score: effectiveScore,
            hasRecord: Boolean(rec),
            note: rec ? (rec.note || '-') : 'لم تُرصد درجة بعد',
            noteColor: rec ? (rec.noteColor || 'default') : 'default',
            customValues
        });
    });

    appData.grades.forEach((rec, idx) => {
        if (normalizeFullName(rec.studentName) !== norm || matchedRecordIndexes.has(idx)) return;
        const customFields = [];
        const customValues = rec.customValues || {};
        const fallbackScore = computeFallbackScoreFromCustomValues(customValues, customFields);
        const rawScore = Number(rec.score || 0);
        const effectiveScore = (rawScore > 0 || fallbackScore === null) ? rawScore : fallbackScore;

        allSubjectsEntries.push({
            subjectId: rec.subjectId || 'general',
            subjectName: rec.subjectId === 'general' ? 'بانتظار رصد المادة' : 'مادة دراسية',
            teacherName: '-',
            maxScore: 100,
            customFields,
            hiddenDefaultColumns: [],
            headerLabels: { ...DEFAULT_HEADER_LABELS },
            score: effectiveScore,
            hasRecord: true,
            note: rec.note || '-',
            noteColor: rec.noteColor || 'default',
            customValues
        });
    });

    const chipsContainer = document.getElementById('studentSubjectsChips');
    chipsContainer.innerHTML = '';

    if (allSubjectsEntries.length > 0 && (!selectedStudentSubjectFilter || !allSubjectsEntries.some(e => e.subjectId === selectedStudentSubjectFilter))) {
        const preferred = allSubjectsEntries.find(e => e.hasRecord && (e.score > 0 || Object.keys(e.customValues || {}).length > 0));
        selectedStudentSubjectFilter = preferred ? preferred.subjectId : allSubjectsEntries[0].subjectId;
    }

    allSubjectsEntries.forEach(entry => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `subject-chip ${selectedStudentSubjectFilter === entry.subjectId ? 'active' : ''}`;
        btn.textContent = `📖 ${entry.subjectName}`;
        btn.onclick = () => {
            selectedStudentSubjectFilter = entry.subjectId;
            renderStudentResult(name, passportCode);
        };
        chipsContainer.appendChild(btn);
    });

    const selectedEntry = allSubjectsEntries.find(item => item.subjectId === selectedStudentSubjectFilter) || allSubjectsEntries[0] || null;

    if (selectedEntry) {
        const maxS = selectedEntry.maxScore || 100;
        const pct = maxS > 0 ? Math.min(100, Math.max(0, (Number(selectedEntry.score || 0) / maxS) * 100)) : 0;
        document.getElementById('resStudentAvg').textContent = `${selectedEntry.score} / ${maxS}`;
        document.getElementById('resStudentStatus').textContent = pct >= 50 ? `🌟 ناجح (${pct.toFixed(1)}%)` : `⚠️ راسب (${pct.toFixed(1)}%)`;
    } else {
        document.getElementById('resStudentAvg').textContent = '0';
        document.getElementById('resStudentStatus').textContent = '—';
    }

    const thead = document.getElementById('studentGradesTableHead');
    const tbody = document.getElementById('studentGradesTableBody');
    tbody.innerHTML = '';

    if (!selectedEntry) {
        thead.innerHTML = `<tr><th>#</th><th>📚 اسم المادة</th></tr>`;
        tbody.innerHTML = `<tr><td colspan="2" style="text-align:center; padding:28px; color:var(--text-muted);">📭 لا توجد مواد متاحة حالياً.</td></tr>`;
        return;
    }

    const hiddenSet = new Set(selectedEntry.hiddenDefaultColumns || []);
    const showScore = !hiddenSet.has('score') || Number(selectedEntry.score || 0) > 0;
    const showEval = !hiddenSet.has('evaluation');
    const showNote = !hiddenSet.has('note');
    const customFields = selectedEntry.customFields || [];

    let headHtml = `
        <tr>
            <th>#</th>
            <th>📚 اسم المادة</th>
            <th>👨‍🏫 أستاذ المادة</th>
    `;
    if (showScore) {
        headHtml += `<th>💯 الدرجة (من ${selectedEntry.maxScore || 100})</th>`;
    }
    if (showEval) {
        headHtml += `<th>🏅 التقدير</th>`;
    }
    customFields.forEach(f => {
        const fMax = f.maxScore ? ` (${f.maxScore})` : '';
        headHtml += `<th>${f.emoji || '🧩'} ${f.name}${fMax}</th>`;
    });
    if (showNote) {
        headHtml += `<th>💬 ملاحظات التدريسي</th>`;
    }
    headHtml += `</tr>`;
    thead.innerHTML = headHtml;

    const maxS = selectedEntry.maxScore || 100;
    const pct = maxS > 0 ? (Number(selectedEntry.score || 0) / maxS) * 100 : 0;

    let rowHtml = `
        <tr>
            <td>1</td>
            <td><strong>${selectedEntry.subjectName}</strong></td>
            <td>${selectedEntry.teacherName}</td>
    `;

    if (showScore) {
        rowHtml += `<td><strong>${selectedEntry.score}</strong> / ${maxS}</td>`;
    }

    if (showEval) {
        const gradeInfo = getGradeEvaluation(pct);
        rowHtml += `<td><span class="grade-pill ${pct >= 50 ? 'grade-pass' : 'grade-fail'}">${gradeInfo}</span></td>`;
    }

    customFields.forEach(f => {
        const entry = selectedEntry.customValues ? selectedEntry.customValues[f.id] : null;
        if (entry && entry.value !== undefined && entry.value !== '') {
            rowHtml += `<td class="text-color-${entry.color || 'default'}">${entry.value}</td>`;
        } else {
            rowHtml += `<td>-</td>`;
        }
    });

    if (showNote) {
        const noteColorClass = `text-color-${selectedEntry.noteColor || 'default'}`;
        rowHtml += `<td class="${noteColorClass}">${selectedEntry.note || '-'}</td>`;
    }

    rowHtml += `</tr>`;
    tbody.innerHTML = rowHtml;
}

// ================= لوحة تحكم التدريسي وتعديل/حذف/إضافة حقول رأس الجدول =================
function populateSubjectDropdown() {
    const select = document.getElementById('subjectSelect');
    select.innerHTML = '';

    if (appData.subjects.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '-- لا توجد مواد مسجلة، أنشئ مادة جديدة من الأسفل --';
        select.appendChild(opt);
        return;
    }

    appData.subjects.forEach(sub => {
        const opt = document.createElement('option');
        opt.value = sub.id;
        opt.textContent = `${sub.name} (${sub.teacher})`;
        select.appendChild(opt);
    });
}

function renderEditableHeaderCell(labelText, onEditFnName, onDeleteFnName) {
    return `
        <span class="th-editable-wrap">
            <span>${labelText}</span>
            <span class="th-actions">
                <button type="button" class="th-action-btn" onclick="${onEditFnName}" title="تعديل عنوان الحقل والإيموجي"><i class="fa-solid fa-pen"></i></button>
                <button type="button" class="th-action-btn delete-col" onclick="${onDeleteFnName}" title="حذف الحقل"><i class="fa-solid fa-xmark"></i></button>
            </span>
        </span>
    `;
}

function splitLeadingEmoji(text, fallback = '🧩') {
    const str = String(text || '').trim();
    const match = str.match(/^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*(.*)$/u);
    if (match) {
        return { emoji: match[1], label: match[2] || match[1] };
    }
    return { emoji: fallback, label: str };
}

async function editDefaultHeaderLabel(colKey) {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject) return;
    ensureSubjectHeaderConfig(subject);

    const currentLabel = subject.headerLabels[colKey] || DEFAULT_HEADER_LABELS[colKey];
    const parsedPart = splitLeadingEmoji(currentLabel, '🧩');
    const updated = await openCustomPrompt({
        title: '✏️ تعديل عنوان الحقل والإيموجي',
        label: 'أدخل الاسم الجديد للحقل:',
        value: parsedPart.label,
        emoji: parsedPart.emoji,
        allowEmoji: true
    });
    if (updated === null) return;

    const clean = typeof updated === 'object' ? String(updated.value || '').trim() : String(updated).trim();
    const chosenEmoji = typeof updated === 'object' ? String(updated.emoji || '').trim() : parsedPart.emoji;
    if (!clean) {
        showToast('⚠️ لا يمكن أن يكون اسم الحقل فارغاً.');
        return;
    }

    subject.headerLabels[colKey] = chosenEmoji ? `${chosenEmoji} ${clean}` : clean;
    saveData();
    const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
    loadTeacherDashboard(query);
    showToast(`✏️ تم تعديل الحقل إلى "${subject.headerLabels[colKey]}"`);
}

function deleteDefaultHeaderColumn(colKey) {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject) return;
    ensureSubjectHeaderConfig(subject);

    const label = subject.headerLabels[colKey] || DEFAULT_HEADER_LABELS[colKey];
    if (confirm(`هل تريد حذف حقل "${label}" من الجدول؟`)) {
        if (!subject.hiddenDefaultColumns.includes(colKey)) {
            subject.hiddenDefaultColumns.push(colKey);
        }
        saveData();
        const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
        loadTeacherDashboard(query);
        showToast(`🗑️ تم حذف حقل "${label}"`);
    }
}

async function editCustomHeaderField(fieldId) {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject || !Array.isArray(subject.customFields)) return;
    const field = subject.customFields.find(f => f.id === fieldId);
    if (!field) return;

    const updated = await openCustomPrompt({
        title: '✏️ تعديل عنوان الحقل والإيموجي',
        label: 'أدخل الاسم الجديد للحقل:',
        value: field.name,
        emoji: field.emoji || '🧩',
        allowEmoji: true
    });
    if (updated === null) return;
    const clean = typeof updated === 'object' ? String(updated.value || '').trim() : String(updated).trim();
    const chosenEmoji = typeof updated === 'object' ? String(updated.emoji || '').trim() : (field.emoji || '🧩');
    if (!clean) {
        showToast('⚠️ لا يمكن أن يكون اسم الحقل فارغاً.');
        return;
    }

    field.name = clean;
    if (chosenEmoji) field.emoji = chosenEmoji;
    saveData();
    const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
    loadTeacherDashboard(query);
    showToast(`✏️ تم تعديل الحقل إلى "${field.emoji || '🧩'} ${clean}"`);
}

function deleteCustomHeaderFieldById(fieldId) {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject || !Array.isArray(subject.customFields)) return;
    const idx = subject.customFields.findIndex(f => f.id === fieldId);
    if (idx === -1) return;

    const fieldName = subject.customFields[idx].name;
    if (confirm(`هل تريد حذف حقل "${fieldName}"؟`)) {
        subject.customFields.splice(idx, 1);
        saveData();
        const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
        loadTeacherDashboard(query);
        showToast(`🗑️ تم حذف حقل "${fieldName}"`);
    }
}

async function quickAddHeaderColumn() {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject) return;
    ensureSubjectHeaderConfig(subject);

    const fieldName = await openCustomPrompt({
        title: '➕ إضافة حقل جديد',
        label: 'أدخل اسم الحقل الجديد الذي تريد إضافته:',
        value: '',
        emoji: '🧩',
        allowEmoji: true
    });
    if (fieldName === null) return;
    const clean = typeof fieldName === 'object' ? String(fieldName.value || '').trim() : String(fieldName).trim();
    const chosenEmoji = typeof fieldName === 'object' ? String(fieldName.emoji || '🧩').trim() : '🧩';
    if (!clean) {
        showToast('⚠️ يرجى إدخال اسم للحقل.');
        return;
    }

    if (!Array.isArray(subject.customFields)) {
        subject.customFields = [];
    }

    const newFieldId = 'field_' + Date.now();
    subject.customFields.push({ id: newFieldId, name: clean, emoji: chosenEmoji || '🧩', maxScore: null });
    saveData();
    const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
    loadTeacherDashboard(query);
    showToast(`➕ تمت إضافة حقل "${clean}" بنجاح`);
}

function loadTeacherDashboard(searchQuery = '') {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject) return;

    ensureSubjectHeaderConfig(subject);

    document.getElementById('dashSubjectName').textContent = `📚 إدارة مادة: ${subject.name}`;
    document.getElementById('dashTeacherName').textContent = `👨‍🏫 التدريسي: ${subject.teacher} | 💯 الدرجة من: ${getSubjectMaxScore(subject)}`;

    const customFields = subject.customFields || [];
    const hiddenCols = new Set(subject.hiddenDefaultColumns || []);
    const labels = subject.headerLabels;

    const showName = !hiddenCols.has('studentName');
    const showCode = !hiddenCols.has('studentCode');
    const showScore = !hiddenCols.has('score');
    const showEval = !hiddenCols.has('evaluation');
    const showNote = !hiddenCols.has('note');
    const showActions = !hiddenCols.has('actions');

    const thead = document.getElementById('teacherGradesTableHead');
    let headersHtml = `
        <tr>
            <th style="width: 44px;"><input type="checkbox" id="selectAllGradesCheckbox" onchange="toggleSelectAllGrades(this.checked)" title="تحديد الكل"></th>
    `;

    if (showName) {
        headersHtml += `<th>${renderEditableHeaderCell(labels.studentName, "editDefaultHeaderLabel('studentName')", "deleteDefaultHeaderColumn('studentName')")}</th>`;
    }
    if (showCode) {
        headersHtml += `<th>${renderEditableHeaderCell(labels.studentCode, "editDefaultHeaderLabel('studentCode')", "deleteDefaultHeaderColumn('studentCode')")}</th>`;
    }
    if (showScore) {
        const scoreTitle = `${labels.score} (${getSubjectMaxScore(subject)})`;
        headersHtml += `<th>${renderEditableHeaderCell(scoreTitle, "editDefaultHeaderLabel('score')", "deleteDefaultHeaderColumn('score')")}</th>`;
    }
    if (showEval) {
        headersHtml += `<th>${renderEditableHeaderCell(labels.evaluation, "editDefaultHeaderLabel('evaluation')", "deleteDefaultHeaderColumn('evaluation')")}</th>`;
    }

    customFields.forEach(f => {
        const fMax = f.maxScore ? ` (${f.maxScore})` : '';
        const title = `${f.emoji || '🧩'} ${f.name}${fMax}`;
        headersHtml += `<th>${renderEditableHeaderCell(title, `editCustomHeaderField('${f.id}')`, `deleteCustomHeaderFieldById('${f.id}')`)}</th>`;
    });

    if (showNote) {
        headersHtml += `<th>${renderEditableHeaderCell(labels.note, "editDefaultHeaderLabel('note')", "deleteDefaultHeaderColumn('note')")}</th>`;
    }
    if (showActions) {
        headersHtml += `
            <th>
                <span class="th-editable-wrap">
                    <span>${labels.actions}</span>
                    <span class="th-actions">
                        <button type="button" class="th-action-btn" onclick="quickAddHeaderColumn()" title="إضافة حقل جديد"><i class="fa-solid fa-plus"></i></button>
                        <button type="button" class="th-action-btn" onclick="editDefaultHeaderLabel('actions')" title="تعديل عنوان الحقل"><i class="fa-solid fa-pen"></i></button>
                        <button type="button" class="th-action-btn delete-col" onclick="deleteDefaultHeaderColumn('actions')" title="حذف الحقل"><i class="fa-solid fa-xmark"></i></button>
                    </span>
                </span>
            </th>
        `;
    }

    headersHtml += `</tr>`;
    thead.innerHTML = headersHtml;

    let subjectGrades = appData.grades
        .map((g, originalIndex) => ({ ...g, originalIndex }))
        .filter(g => g.subjectId === currentSubjectId);

    updateStats(subjectGrades, subject);

    if (searchQuery) {
        subjectGrades = subjectGrades.filter(g => 
            g.studentName.toLowerCase().includes(searchQuery) || 
            String(g.studentCode || '').toLowerCase().includes(searchQuery)
        );
    }

    const tbody = document.getElementById('teacherGradesTableBody');
    tbody.innerHTML = '';

    const visibleColsCount = 1
        + (showName ? 1 : 0)
        + (showCode ? 1 : 0)
        + (showScore ? 1 : 0)
        + (showEval ? 1 : 0)
        + customFields.length
        + (showNote ? 1 : 0)
        + (showActions ? 1 : 0);

    if (subjectGrades.length === 0) {
        tbody.innerHTML = `<tr><td colspan="${visibleColsCount}" style="text-align:center; padding: 32px; color: var(--text-muted);">📭 لا توجد درجات مسجلة حالياً. اضغط على "➕ إضافة طالب" أو "📥 استيراد جماعي" للبدء.</td></tr>`;
        updateSelectionToolbar(subjectGrades);
        return;
    }

    const maxS = getSubjectMaxScore(subject);

    subjectGrades.forEach(g => {
        const pct = maxS > 0 ? (Number(g.score || 0) / maxS) * 100 : 0;
        const evalText = getGradeEvaluation(pct);
        const noteColorClass = `text-color-${g.noteColor || 'default'}`;
        const passport = ensureStudentPassport(g.studentName, false);
        const studentSecretCode = g.studentCode || passport.code;
        const isChecked = selectedGradeIndices.has(g.originalIndex);
        const escapedName = String(g.studentName || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");

        let rowHtml = `
            <tr>
                <td>
                    <input type="checkbox" class="row-select-checkbox" ${isChecked ? 'checked' : ''} onchange="toggleGradeSelection(${g.originalIndex}, this.checked)">
                </td>
        `;

        if (showName) {
            rowHtml += `<td><strong>${g.studentName}</strong></td>`;
        }
        if (showCode) {
            rowHtml += `
                <td>
                    <code dir="ltr" style="cursor:pointer;" onclick="copyTextToClipboard('${studentSecretCode}')" title="انقر لنسخ رمز الطالب">${studentSecretCode}</code>
                </td>
            `;
        }
        if (showScore) {
            rowHtml += `<td><strong>${g.score}</strong></td>`;
        }
        if (showEval) {
            rowHtml += `<td><span class="grade-pill ${pct >= 50 ? 'grade-pass' : 'grade-fail'}">${evalText}</span></td>`;
        }

        customFields.forEach(f => {
            const entry = (g.customValues && g.customValues[f.id]) ? g.customValues[f.id] : { value: '-', color: 'default' };
            rowHtml += `<td class="text-color-${entry.color || 'default'}">${entry.value || '-'}</td>`;
        });

        if (showNote) {
            rowHtml += `<td class="${noteColorClass}">${g.note || '-'}</td>`;
        }
        if (showActions) {
            rowHtml += `
                <td>
                    <div class="action-btns">
                        <button type="button" class="btn-outline btn-sm" onclick="refreshStudentFirstTimeState('${escapedName}')" title="ريفرش الطالب ليدخل كأول مرة"><i class="fa-solid fa-rotate-right"></i></button>
                        <button class="btn-edit" onclick="openEditGradeModal(${g.originalIndex})" title="تعديل"><i class="fa-solid fa-pen"></i></button>
                        <button class="btn-delete" onclick="deleteGrade(${g.originalIndex})" title="حذف"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </td>
            `;
        }

        rowHtml += `</tr>`;
        tbody.innerHTML += rowHtml;
    });

    updateSelectionToolbar(subjectGrades);
}

// ================= التحديد والحذف المحدد وحذف الكل =================
function toggleGradeSelection(originalIndex, checked) {
    if (checked) {
        selectedGradeIndices.add(originalIndex);
    } else {
        selectedGradeIndices.delete(originalIndex);
    }
    const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
    let visibleGrades = appData.grades
        .map((g, originalIndex) => ({ ...g, originalIndex }))
        .filter(g => g.subjectId === currentSubjectId);
    if (query) {
        visibleGrades = visibleGrades.filter(g =>
            g.studentName.toLowerCase().includes(query) ||
            String(g.studentCode || '').toLowerCase().includes(query)
        );
    }
    updateSelectionToolbar(visibleGrades);
}

function toggleSelectAllGrades(checked) {
    const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
    let visibleGrades = appData.grades
        .map((g, originalIndex) => ({ ...g, originalIndex }))
        .filter(g => g.subjectId === currentSubjectId);
    if (query) {
        visibleGrades = visibleGrades.filter(g =>
            g.studentName.toLowerCase().includes(query) ||
            String(g.studentCode || '').toLowerCase().includes(query)
        );
    }

    visibleGrades.forEach(g => {
        if (checked) {
            selectedGradeIndices.add(g.originalIndex);
        } else {
            selectedGradeIndices.delete(g.originalIndex);
        }
    });

    loadTeacherDashboard(query);
}

function updateSelectionToolbar(visibleGrades = []) {
    const deleteSelectedBtn = document.getElementById('deleteSelectedBtn');
    const selectedCountEl = document.getElementById('selectedGradesCount');
    const deleteAllBtn = document.getElementById('deleteAllBtn');
    const selectAllCheckbox = document.getElementById('selectAllGradesCheckbox');

    const validSelectedCount = Array.from(selectedGradeIndices).filter(
        idx => idx >= 0 && idx < appData.grades.length && appData.grades[idx]?.subjectId === currentSubjectId
    ).length;

    if (selectedCountEl) selectedCountEl.textContent = validSelectedCount;
    if (deleteSelectedBtn) {
        deleteSelectedBtn.style.display = validSelectedCount > 0 ? 'inline-flex' : 'none';
    }

    const subjectTotalCount = appData.grades.filter(g => g.subjectId === currentSubjectId).length;
    if (deleteAllBtn) {
        deleteAllBtn.style.display = subjectTotalCount > 0 ? 'inline-flex' : 'none';
    }

    if (selectAllCheckbox) {
        selectAllCheckbox.checked = visibleGrades.length > 0 && visibleGrades.every(g => selectedGradeIndices.has(g.originalIndex));
    }
}

function deleteSelectedGrades() {
    const indicesToDelete = Array.from(selectedGradeIndices).filter(
        idx => idx >= 0 && idx < appData.grades.length && appData.grades[idx]?.subjectId === currentSubjectId
    );
    if (indicesToDelete.length === 0) return;

    if (confirm(`هل أنت متأكد من حذف (${indicesToDelete.length}) من الطلبة المحددين نهائياً؟`)) {
        const indexSet = new Set(indicesToDelete);
        appData.grades = appData.grades.filter((_, idx) => !indexSet.has(idx));
        selectedGradeIndices.clear();
        saveData();
        const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
        loadTeacherDashboard(query);
        showToast(`🗑️ تم حذف (${indicesToDelete.length}) طالب محدد بنجاح`);
    }
}

function deleteAllGrades() {
    const subjectGradesCount = appData.grades.filter(g => g.subjectId === currentSubjectId).length;
    if (subjectGradesCount === 0) {
        showToast('📭 لا توجد درجات لحذفها في هذه المادة.');
        return;
    }

    if (confirm(`هل أنت متأكد من حذف جميع درجات الطلبة في هذه المادة (${subjectGradesCount} طالب) نهائياً؟`)) {
        appData.grades = appData.grades.filter(g => g.subjectId !== currentSubjectId);
        selectedGradeIndices.clear();
        saveData();
        const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
        loadTeacherDashboard(query);
        showToast('🧹 تم حذف جميع درجات المادة بنجاح');
    }
}

function updateStats(grades, subject = null) {
    const total = grades.length;
    document.getElementById('statTotalStudents').textContent = total;

    if (total === 0) {
        document.getElementById('statPassRate').textContent = '0%';
        document.getElementById('statAvgGrade').textContent = '0';
        document.getElementById('statMaxGrade').textContent = '0';
        return;
    }

    const maxS = getSubjectMaxScore(subject);
    const passed = grades.filter(g => ((Number(g.score || 0) / maxS) * 100) >= 50).length;
    const sum = grades.reduce((acc, g) => acc + Number(g.score || 0), 0);
    const max = Math.max(...grades.map(g => Number(g.score || 0)));

    document.getElementById('statPassRate').textContent = Math.round((passed / total) * 100) + '%';
    document.getElementById('statAvgGrade').textContent = (sum / total).toFixed(1);
    document.getElementById('statMaxGrade').textContent = max;
}

// ================= بناء الحقول الديناميكية داخل نافذة الإضافة/التعديل =================
function buildDynamicFieldsInputs(existingValues = {}) {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    const container = document.getElementById('dynamicFieldsContainer');
    container.innerHTML = '';

    if (!subject || !subject.customFields || subject.customFields.length === 0) return;

    subject.customFields.forEach(field => {
        const saved = existingValues[field.id] || { value: '', color: 'default' };
        const inputId = `custom_input_${field.id}`;
        const fEmoji = field.emoji || '🧩';
        const fMaxLabel = field.maxScore ? ` (من ${field.maxScore})` : '';

        const fieldHtml = `
            <div class="form-group">
                <div class="label-with-colors">
                    <label>${fEmoji} ${field.name}${fMaxLabel}</label>
                    <div class="color-picker" data-target="${inputId}" data-color="${saved.color}">
                        <button type="button" class="color-dot dot-default ${saved.color === 'default' ? 'active' : ''}" data-val="default" title="افتراضي">⚪</button>
                        <button type="button" class="color-dot dot-green ${saved.color === 'green' ? 'active' : ''}" data-val="green" title="أخضر">🟢</button>
                        <button type="button" class="color-dot dot-yellow ${saved.color === 'yellow' ? 'active' : ''}" data-val="yellow" title="أصفر">🟡</button>
                        <button type="button" class="color-dot dot-red ${saved.color === 'red' ? 'active' : ''}" data-val="red" title="أحمر">🔴</button>
                    </div>
                </div>
                <input type="text" id="${inputId}" class="text-color-${saved.color}" value="${saved.value}" placeholder="أدخل محتوى ${field.name}...">
            </div>
        `;
        container.innerHTML += fieldHtml;
    });

    bindColorPickers(container);
}

// ================= إدارة حقول المادة المخصصة + الترتيب والنقل لأي موقع =================
function openManageFieldsModal() {
    resetFieldEmojiSelection('🧩');
    if (document.getElementById('newFieldMaxInput')) document.getElementById('newFieldMaxInput').value = '';
    renderCustomFieldsList();
    document.getElementById('manageFieldsModal').classList.add('show');
}

function renderCustomFieldsList() {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    const list = document.getElementById('customFieldsList');
    const fields = subject.customFields || [];

    if (fields.length === 0) {
        list.innerHTML = `<p style="text-align:center; color: var(--text-muted); padding: 15px;">📭 لا توجد حقول إضافية حالياً. أضف حقلاً من الأعلى.</p>`;
        return;
    }

    list.innerHTML = fields.map((f, idx) => {
        const maxBadge = f.maxScore ? ` <small style="opacity:0.75;">(من ${f.maxScore})</small>` : '';
        return `
            <div class="custom-field-item">
                <strong>#${idx + 1} ${f.emoji || '🧩'} ${f.name}${maxBadge}</strong>
                <div style="display:flex; gap:6px; align-items:center;">
                    <button type="button" class="btn-outline btn-sm" onclick="moveCustomField(${idx}, -1)" ${idx === 0 ? 'disabled' : ''} title="نقل للأعلى">⬆️</button>
                    <button type="button" class="btn-outline btn-sm" onclick="moveCustomField(${idx}, 1)" ${idx === fields.length - 1 ? 'disabled' : ''} title="نقل للأسفل">⬇️</button>
                    <button type="button" class="btn-outline btn-sm" onclick="editCustomFieldEmoji('${f.id}')" title="تعديل الإيموجي">${f.emoji || '🧩'}</button>
                    <button type="button" class="btn-edit" onclick="editCustomHeaderField('${f.id}').then(() => renderCustomFieldsList());" title="تعديل الحقل">
                        <i class="fa-solid fa-pen"></i>
                    </button>
                    <button type="button" class="btn-delete" onclick="deleteCustomField(${idx})" title="حذف الحقل">
                        <i class="fa-solid fa-trash"></i>
                    </button>
                </div>
            </div>
        `;
    }).join('');
}

function moveCustomField(index, direction) {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject || !Array.isArray(subject.customFields)) return;
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= subject.customFields.length) return;

    const temp = subject.customFields[index];
    subject.customFields[index] = subject.customFields[targetIdx];
    subject.customFields[targetIdx] = temp;

    saveData();
    renderCustomFieldsList();
    const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
    loadTeacherDashboard(query);
    showToast('↕️ تم تحديث ترتيب الحقول');
}

function deleteCustomField(index) {
    if (confirm('هل تريد حذف هذا الحقل من المادة؟')) {
        const subject = appData.subjects.find(s => s.id === currentSubjectId);
        subject.customFields.splice(index, 1);
        saveData();
        renderCustomFieldsList();
        loadTeacherDashboard();
        showToast('🗑️ تم حذف الحقل بنجاح');
    }
}

// ================= قراءة الأعمدة والأسماء (عربية وإنجليزية) وتنزيلها حسب ترتيب الملف =================
function normalizeArabicHeaderKey(rawTitle) {
    const clean = String(rawTitle || '')
        .replace(/^🧩\s*/, '')
        .replace(/[\u064B-\u065F\u0670]/g, '')
        .replace(/[إأآا]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/[:：=|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

    if (!clean) return '';
    if (clean === 'ت' || clean === 'تسلسل' || clean === '#' || clean === 'no' || clean === 'id' || clean === 'seq') return 'seq';
    if (
        clean.includes('اسم الطالب') ||
        clean.includes('الاسم الرباعي') ||
        clean === 'الاسم' ||
        clean === 'الطالب' ||
        clean === 'name' ||
        clean === 'student name' ||
        clean === 'full name'
    ) return 'studentName';
    if (clean.includes('group') || clean.includes('كروب') || clean.includes('مجموعه') || clean.includes('شعبه')) return 'group';
    if (clean.includes('mid')) return 'mid';
    if (clean.includes('sum')) return 'sum';
    if (clean.includes('ملاحظ') || clean === 'note' || clean === 'notes') return 'note';
    return clean;
}

function detectHeaderSchemaFromColumns(cols) {
    const map = {};
    let recognizedCount = 0;

    cols.forEach((colText, idx) => {
        const key = normalizeArabicHeaderKey(colText);
        if (!key) return;
        if (key === 'seq') {
            map.seq = idx;
            recognizedCount++;
        } else if (key === 'studentName') {
            map.studentName = idx;
            recognizedCount++;
        } else if (key === 'group') {
            map.group = idx;
            recognizedCount++;
        } else if (key === 'mid') {
            map.mid = idx;
            recognizedCount++;
        } else if (key === 'sum') {
            map.sum = idx;
            recognizedCount++;
        } else if (key === 'note') {
            map.note = idx;
            recognizedCount++;
        } else {
            map[`extra_${idx}`] = { index: idx, title: String(colText).trim() };
        }
    });

    if (recognizedCount >= 2 || (map.studentName !== undefined && (map.sum !== undefined || map.mid !== undefined || map.group !== undefined))) {
        return map;
    }
    return null;
}

function normalizeFieldTitle(rawTitle) {
    return String(rawTitle || '')
        .replace(/^🧩\s*/, '')
        .replace(/[:：=]+$/, '')
        .trim();
}

function ensureSubjectCustomField(subject, rawFieldName, emoji = '🧩', maxScore = null) {
    const cleanName = normalizeFieldTitle(rawFieldName);
    if (!cleanName) return null;

    if (!Array.isArray(subject.customFields)) {
        subject.customFields = [];
    }

    const existing = subject.customFields.find(
        f => normalizeArabicHeaderKey(f.name) === normalizeArabicHeaderKey(cleanName)
    );
    if (existing) {
        if (maxScore && !existing.maxScore) existing.maxScore = maxScore;
        return existing;
    }

    const newField = {
        id: 'field_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        name: cleanName,
        emoji: emoji || '🧩',
        maxScore: maxScore || null
    };
    subject.customFields.push(newField);
    return newField;
}

function isHeaderRow(parts) {
    if (detectHeaderSchemaFromColumns(parts)) return true;
    const joined = parts.join(' ').trim();
    const hasNumber = parts.some(p => {
        const cleaned = String(p).replace(/[^\d.-]/g, '');
        return cleaned !== '' && !Number.isNaN(Number(cleaned));
    });
    if (hasNumber) return false;
    return /^(الاسم|الاسم الرباعي|اسم الطالب|الطالب|name|student\s*name|الرمز|الكود|الدرجة|النتيجة|الملاحظات|ت|تسلسل)(\s|,|،|\t|$)/i.test(joined) && parts.length <= 8;
}

function splitRowIntoColumns(line) {
    if (line.includes('\t')) {
        return line.split('\t').map(p => p.trim());
    }
    if (line.includes('|')) {
        return line.split('|').map(p => p.trim());
    }
    return line.split(/[,،]/).map(p => p.trim());
}

function looksLikePersonName(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length < 2) return false;
    if (/^\d+([.,/]\d+)?$/.test(clean)) return false;
    if (/^(sum|mid|group|a\d+|b\d+|c\d+|d\d+)$/i.test(clean)) return false;
    return /^[\u0600-\u06FFa-zA-Z]+(?:\s+[\u0600-\u06FFa-zA-Z]+)+$/.test(clean);
}

function extractLinesFromDocxXml(xmlString) {
    const lines = [];

    const trMatches = xmlString.match(/<w:tr[\s\S]*?<\/w:tr>/g);
    if (trMatches && trMatches.length > 0) {
        trMatches.forEach(tr => {
            const tcMatches = tr.match(/<w:tc[\s\S]*?<\/w:tc>/g) || [];
            const cells = tcMatches.map(tc => {
                const pList = tc.match(/<w:p[\s\S]*?<\/w:p>/g) || [tc];
                const cellText = pList.map(p => {
                    const runs = p.match(/<w:r[\s\S]*?<\/w:r>/g) || [];
                    return runs.map(r => {
                        if (/<w:tab\b[^>]*\/?>/.test(r)) return '\t';
                        const ts = (r.match(/<w:t[^>]*>[\s\S]*?<\/w:t>/g) || [])
                            .map(t => decodeXmlEntities(t.replace(/<[^>]+>/g, '')));
                        return ts.join('');
                    }).join('');
                }).join(' ');
                return cellText.replace(/\s+/g, ' ').trim();
            });

            if (cells.some(Boolean)) {
                lines.push(cells.join('\t'));
            }
        });
        if (lines.length > 0) return lines.join('\n');
    }

    const pMatches = xmlString.match(/<w:p[\s\S]*?<\/w:p>/g) || [];
    pMatches.forEach(p => {
        const runs = p.match(/<w:r[\s\S]*?<\/w:r>/g) || [];
        let rowStr = '';

        if (runs.length > 0) {
            runs.forEach(r => {
                if (/<w:tab\b[^>]*\/?>/.test(r)) {
                    rowStr += '\t';
                    return;
                }
                const ts = (r.match(/<w:t[^>]*>[\s\S]*?<\/w:t>/g) || [])
                    .map(t => decodeXmlEntities(t.replace(/<[^>]+>/g, '')));
                rowStr += ts.join('');
            });
        } else {
            const ts = (p.match(/<w:t[^>]*>[\s\S]*?<\/w:t>/g) || [])
                .map(t => decodeXmlEntities(t.replace(/<[^>]+>/g, '')));
            rowStr = ts.join('');
        }

        rowStr = rowStr.replace(/\u00A0/g, ' ').trim();
        if (!rowStr) return;
        lines.push(rowStr);
    });

    return lines.join('\n');
}

function parseRowsText(rawText, options = {}) {
    const allowLooseData = Boolean(options.allowLooseData);
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    const rawLines = String(rawText || '')
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean);

    const expandedLines = [];
    for (let i = 0; i < rawLines.length; i++) {
        const current = rawLines[i];
        if (current === '|') continue;
        if (current.includes('|')) {
            const cols = current.split('|').map(c => c.trim());
            const nonEmpty = cols.filter(Boolean);
            const hasNameLike = nonEmpty.some(c => looksLikePersonName(c) || /^[\u0600-\u06FFa-zA-Z]{2,}$/.test(c));
            if (nonEmpty.length >= 2 && hasNameLike) {
                expandedLines.push(cols.join('\t'));
                continue;
            }
        }
        expandedLines.push(current);
    }

    const parsed = [];
    let skipped = 0;
    let headerSchema = null;

    expandedLines.forEach((line, idx) => {
        let parts = splitRowIntoColumns(line);

        if (parts.length === 1) {
            const pipeParts = line.split('|').map(s => s.trim());
            if (pipeParts.length >= 2) {
                parts = pipeParts;
            } else {
                const spaceTokens = line.split(/\s+/).filter(Boolean);
                const nameTokens = spaceTokens.filter(t => /^[\u0600-\u06FFa-zA-Z]+$/.test(t) && !/^(sum|mid|group)$/i.test(t));
                if (nameTokens.length >= 2) {
                    const firstNameIdx = spaceTokens.findIndex(t => /^[\u0600-\u06FFa-zA-Z]+$/.test(t) && !/^(sum|mid|group)$/i.test(t));
                    let lastNameIdx = firstNameIdx;
                    for (let k = firstNameIdx; k < spaceTokens.length; k++) {
                        if (/^[\u0600-\u06FFa-zA-Z]+$/.test(spaceTokens[k]) && !/^(sum|mid|group)$/i.test(spaceTokens[k])) {
                            lastNameIdx = k;
                        } else {
                            break;
                        }
                    }
                    const beforeName = spaceTokens.slice(0, firstNameIdx);
                    const nameStr = spaceTokens.slice(firstNameIdx, lastNameIdx + 1).join(' ');
                    const afterName = spaceTokens.slice(lastNameIdx + 1);
                    parts = [...beforeName, nameStr, ...afterName].filter(p => p !== '');
                }
            }
        }

        if (parts.every(p => p === '')) {
            skipped++;
            return;
        }

        const detectedSchema = detectHeaderSchemaFromColumns(parts);
        if (detectedSchema) {
            headerSchema = detectedSchema;
            if (subject) {
                const orderedFileFields = [];
                for (let colIdx = 0; colIdx < parts.length; colIdx++) {
                    if (headerSchema.group === colIdx) {
                        const f = ensureSubjectCustomField(subject, 'Group', '👥');
                        if (f) orderedFileFields.push(f);
                    } else if (headerSchema.mid === colIdx) {
                        const f = ensureSubjectCustomField(subject, 'Mid 10%', '📝', 10);
                        if (f) orderedFileFields.push(f);
                    } else if (headerSchema.sum === colIdx) {
                        const f = ensureSubjectCustomField(subject, 'SUM 40%', '💯', 40);
                        if (f) orderedFileFields.push(f);
                    } else if (headerSchema[`extra_${colIdx}`]?.title) {
                        const f = ensureSubjectCustomField(subject, headerSchema[`extra_${colIdx}`].title, '🧩');
                        if (f) orderedFileFields.push(f);
                    }
                }
                if (orderedFileFields.length > 0) {
                    const fileFieldIds = new Set(orderedFileFields.map(x => x.id));
                    const remaining = (subject.customFields || []).filter(x => !fileFieldIds.has(x.id));
                    subject.customFields = [...orderedFileFields, ...remaining];
                }
            }
            return;
        }

        if (isHeaderRow(parts)) {
            return;
        }

        let studentName = '';
        let groupVal = '';
        let midVal = '';
        let sumVal = '';
        let noteVal = '';
        const customValues = {};

        if (headerSchema) {
            if (headerSchema.studentName !== undefined && parts[headerSchema.studentName] !== undefined) {
                studentName = String(parts[headerSchema.studentName] || '').replace(/\s+/g, ' ').trim();
            }
            if (!looksLikePersonName(studentName)) {
                const nameMatch = parts.find(p => looksLikePersonName(p));
                if (nameMatch) studentName = String(nameMatch).replace(/\s+/g, ' ').trim();
            }

            if (headerSchema.group !== undefined && parts[headerSchema.group] !== undefined) {
                groupVal = String(parts[headerSchema.group] || '').trim();
            }
            if (headerSchema.mid !== undefined && parts[headerSchema.mid] !== undefined) {
                midVal = String(parts[headerSchema.mid] || '').trim();
            }
            if (headerSchema.sum !== undefined && parts[headerSchema.sum] !== undefined) {
                sumVal = String(parts[headerSchema.sum] || '').trim();
            }
            if (headerSchema.note !== undefined && parts[headerSchema.note] !== undefined) {
                noteVal = String(parts[headerSchema.note] || '').trim();
            }

            if (subject && groupVal !== '') {
                const fGroup = ensureSubjectCustomField(subject, 'Group', '👥');
                if (fGroup) customValues[fGroup.id] = { value: groupVal, color: 'default' };
            }
            if (subject && midVal !== '') {
                const fMid = ensureSubjectCustomField(subject, 'Mid 10%', '📝', 10);
                if (fMid) customValues[fMid.id] = { value: midVal, color: 'default' };
            }
            if (subject && sumVal !== '') {
                const fSum = ensureSubjectCustomField(subject, 'SUM 40%', '💯', 40);
                if (fSum) customValues[fSum.id] = { value: sumVal, color: 'default' };
            }

            Object.keys(headerSchema).forEach(k => {
                if (k.startsWith('extra_')) {
                    const colInfo = headerSchema[k];
                    const cellVal = String(parts[colInfo.index] || '').trim();
                    if (cellVal && subject) {
                        const extraField = ensureSubjectCustomField(subject, colInfo.title, '🧩');
                        if (extraField) {
                            customValues[extraField.id] = { value: cellVal, color: 'default' };
                        }
                    }
                }
            });
        } else {
            const nameMatch = parts.find(p => looksLikePersonName(p));
            if (nameMatch) {
                studentName = String(nameMatch).replace(/\s+/g, ' ').trim();
            }

            let scoreIndex = -1;
            let parsedNum = null;
            for (let i = 0; i < parts.length; i++) {
                const rawCell = String(parts[i]).trim();
                if (rawCell === studentName) continue;
                const cleanedNum = rawCell.replace(/[٪%]/g, '').trim();
                const num = Number(cleanedNum);
                if (cleanedNum !== '' && !Number.isNaN(num) && num >= 0 && num <= 1000) {
                    scoreIndex = i;
                    parsedNum = Math.round(num * 10) / 10;
                    break;
                }
            }

            if (!studentName) {
                const textCandidate = parts.find(p => {
                    const c = String(p).trim();
                    const num = Number(c.replace(/[٪%]/g, '').trim());
                    return c !== '' && (c.replace(/[٪%]/g, '').trim() === '' || Number.isNaN(num));
                });
                if (textCandidate) {
                    studentName = String(textCandidate).replace(/\s+/g, ' ').trim();
                } else if (allowLooseData) {
                    studentName = `طالب ${idx + 1}`;
                } else {
                    skipped++;
                    return;
                }
            }

            if (scoreIndex !== -1 && parsedNum !== null) {
                sumVal = String(parsedNum);
            }
        }

        if (!studentName || /^\d+([.,/]\d+)?$/.test(studentName)) {
            const fallbackName = parts.find(p => looksLikePersonName(p));
            studentName = fallbackName ? String(fallbackName).replace(/\s+/g, ' ').trim() : `طالب ${idx + 1}`;
        }
        studentName = String(studentName).replace(/\s+/g, ' ').trim();

        const sumNum = sumVal !== '' && !Number.isNaN(Number(sumVal)) ? Number(sumVal) : null;
        const midNum = midVal !== '' && !Number.isNaN(Number(midVal)) ? Number(midVal) : null;

        let finalScore = 0;
        if (sumNum !== null) {
            finalScore = Math.round(sumNum * 10) / 10;
        } else if (midNum !== null) {
            finalScore = Math.round(midNum * 10) / 10;
        }

        const passport = ensureStudentPassport(studentName, false);

        parsed.push({
            subjectId: currentSubjectId,
            studentName,
            studentCode: passport.code,
            score: finalScore,
            note: noteVal,
            noteColor: 'default',
            customValues
        });
    });

    return { parsed, skipped };
}

function applyImportedRecords(records, overwrite) {
    let added = 0;
    let updated = 0;

    records.forEach(rec => {
        const passport = ensureStudentPassport(rec.studentName, false);
        const existingIdx = appData.grades.findIndex(
            g => g.subjectId === rec.subjectId && normalizeFullName(g.studentName) === normalizeFullName(rec.studentName)
        );

        if (existingIdx !== -1) {
            if (overwrite) {
                const mergedCustom = {
                    ...(appData.grades[existingIdx].customValues || {}),
                    ...(rec.customValues || {})
                };
                appData.grades[existingIdx] = {
                    ...appData.grades[existingIdx],
                    studentName: rec.studentName,
                    studentCode: passport.code,
                    score: rec.score,
                    note: rec.note || appData.grades[existingIdx].note,
                    customValues: mergedCustom
                };
                updated++;
            }
        } else {
            appData.grades.push({
                ...rec,
                studentCode: passport.code
            });
            added++;
        }
    });

    saveData();
    loadTeacherDashboard();
    return { added, updated };
}

function openBulkImportModal() {
    switchImportTab('paste');
    document.getElementById('bulkImportModal').classList.add('show');
}

function switchImportTab(tab) {
    const isPaste = tab === 'paste';
    document.getElementById('tabPasteBtn').classList.toggle('active', isPaste);
    document.getElementById('tabFileBtn').classList.toggle('active', !isPaste);
    document.getElementById('importPastePanel').style.display = isPaste ? 'block' : 'none';
    document.getElementById('importFilePanel').style.display = isPaste ? 'none' : 'block';
}

function processBulkPaste() {
    const text = document.getElementById('bulkPasteTextarea').value;
    const overwrite = document.getElementById('overwriteExistingCheckbox').checked;
    const { parsed, skipped } = parseRowsText(text, { allowLooseData: true });

    if (parsed.length === 0) {
        showToast('❌ لم يتم العثور على بيانات في النص الملصوق.');
        return;
    }

    const { added, updated } = applyImportedRecords(parsed, overwrite);
    document.getElementById('bulkPasteTextarea').value = '';
    closeModal('bulkImportModal');
    showToast(`🎉 تم الاستيراد: ${added} جديد، ${updated} محدّث${skipped ? ` (تخطي ${skipped})` : ''}`);
}

function decodeXmlEntities(str) {
    return str
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
}

async function extractTextFromPdfFile(file) {
    if (!window.pdfjsLib) {
        await new Promise((resolve, reject) => {
            const existingScript = document.querySelector('script[data-pdfjs-loader="1"]');
            if (existingScript) {
                existingScript.addEventListener('load', resolve, { once: true });
                existingScript.addEventListener('error', () => reject(new Error('تعذر تحميل مكتبة قراءة PDF.')), { once: true });
                return;
            }
            const script = document.createElement('script');
            script.src = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js';
            script.dataset.pdfjsLoader = '1';
            script.onload = resolve;
            script.onerror = () => reject(new Error('تعذر تحميل مكتبة قراءة PDF.'));
            document.head.appendChild(script);
        });
    }

    const pdfjsLib = window.pdfjsLib;
    if (!pdfjsLib || typeof pdfjsLib.getDocument !== 'function') {
        throw new Error('مكتبة قراءة PDF غير متوفرة حالياً.');
    }

    if (pdfjsLib.GlobalWorkerOptions) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
    }

    const arrayBuffer = await file.arrayBuffer();
    const pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const allLines = [];

    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
        const page = await pdfDoc.getPage(pageNum);
        const textContent = await page.getTextContent();
        const items = textContent.items || [];

        const rowsByY = [];
        items.forEach(item => {
            const str = String(item.str || '').trim();
            if (!str) return;
            const y = item.transform && Array.isArray(item.transform) ? Math.round(item.transform[5]) : 0;
            const x = item.transform && Array.isArray(item.transform) ? Math.round(item.transform[4]) : 0;

            let row = rowsByY.find(r => Math.abs(r.y - y) <= 4);
            if (!row) {
                row = { y, cells: [] };
                rowsByY.push(row);
            }
            row.cells.push({ x, str });
        });

        rowsByY.sort((a, b) => b.y - a.y);
        rowsByY.forEach(row => {
            row.cells.sort((a, b) => a.x - b.x);
            const lineText = row.cells.map(c => c.str).join('\t').replace(/\s+/g, ' ').trim();
            if (lineText) {
                allLines.push(lineText);
            }
        });
    }

    return allLines.join('\n');
}

async function extractTextFromUploadedFile(file) {
    const fileName = file.name.toLowerCase();

    if (fileName.endsWith('.pdf') || file.type === 'application/pdf') {
        return await extractTextFromPdfFile(file);
    }

    if (fileName.endsWith('.docx')) {
        if (typeof JSZip === 'undefined') {
            throw new Error('مكتبة قراءة ملفات DOCX غير متوفرة حالياً.');
        }
        const zip = await JSZip.loadAsync(await file.arrayBuffer());
        const xmlParts = [];

        const mainDoc = zip.file('word/document.xml');
        if (mainDoc) {
            xmlParts.push(await mainDoc.async('string'));
        }

        Object.keys(zip.files).forEach(path => {
            if (/^word\/(header|footer)\d*\.xml$/i.test(path)) {
                xmlParts.push(zip.file(path).async('string'));
            }
        });

        const resolvedXml = await Promise.all(xmlParts);
        if (resolvedXml.length === 0) {
            throw new Error('تعذر قراءة محتوى مستند Word.');
        }

        return resolvedXml.map(extractLinesFromDocxXml).filter(Boolean).join('\n');
    }

    if (fileName.endsWith('.doc')) {
        const raw = await file.text();
        if (raw.includes('<html') || raw.includes('<body') || raw.includes('<table')) {
            const div = document.createElement('div');
            div.innerHTML = raw;
            const rows = Array.from(div.querySelectorAll('tr'));
            if (rows.length > 0) {
                return rows
                    .map(r => Array.from(r.querySelectorAll('td, th')).map(c => c.textContent.trim()).join('\t'))
                    .filter(Boolean)
                    .join('\n');
            }
            return div.innerText || div.textContent || '';
        }
        return raw.replace(/[^\u0600-\u06FFa-zA-Z0-9\s,،.\-\t\r\n]/g, ' ');
    }

    return await file.text();
}

async function processBulkCsvFile() {
    const fileInput = document.getElementById('bulkCsvFileInput');
    const file = fileInput.files[0];
    if (!file) {
        showToast('📄 يرجى اختيار ملف PDF أو Word أو CSV أولاً.');
        return;
    }

    const overwrite = document.getElementById('overwriteFileExistingCheckbox').checked;

    try {
        const content = await extractTextFromUploadedFile(file);
        const { parsed, skipped } = parseRowsText(content, { allowLooseData: true });

        if (parsed.length === 0) {
            showToast('❌ الملف فارغ أو لا يحتوي على نص قابل للقراءة (تأكد أن ملف PDF نصي وليس صورة ممسوحة ضوئياً).');
            return;
        }

        const { added, updated } = applyImportedRecords(parsed, overwrite);
        fileInput.value = '';
        closeModal('bulkImportModal');
        showToast(`🎉 تم الاستيراد الملف: ${added} جديد، ${updated} محدّث${skipped ? ` (تخطي ${skipped})` : ''}`);
    } catch (err) {
        showToast(`❌ ${err.message || 'حدث خطأ أثناء قراءة الملف'}`);
    }
}

function exportSubjectCSV() {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject) return;

    const subjectGrades = appData.grades.filter(g => g.subjectId === currentSubjectId);
    if (subjectGrades.length === 0) {
        showToast('📭 لا توجد درجات لتصديرها في هذه المادة.');
        return;
    }

    const customFields = subject.customFields || [];
    const maxS = getSubjectMaxScore(subject);
    const headers = ['الاسم الرباعي', 'رمز الدخول', 'الدرجة النهائية', 'التقدير', ...customFields.map(f => `${f.emoji || '🧩'} ${f.name}`), 'الملاحظات'];

    const csvLines = [headers.join(',')];
    subjectGrades.forEach(g => {
        const pct = maxS > 0 ? (Number(g.score || 0) / maxS) * 100 : 0;
        const customCols = customFields.map(f => {
            const val = (g.customValues && g.customValues[f.id]) ? g.customValues[f.id].value : '';
            return `"${String(val).replace(/"/g, '""')}"`;
        });
        const row = [
            `"${String(g.studentName).replace(/"/g, '""')}"`,
            `"${String(g.studentCode || '').replace(/"/g, '""')}"`,
            g.score,
            `"${getGradeEvaluation(pct)}"`,
            ...customCols,
            `"${String(g.note || '').replace(/"/g, '""')}"`
        ];
        csvLines.push(row.join(','));
    });

    const bom = '\uFEFF';
    const blob = new Blob([bom + csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${subject.name}_grades.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('📤 تم تصدير ملف الدرجات بصيغة CSV');
}

function exportSubjectWord() {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject) return;

    const subjectGrades = appData.grades.filter(g => g.subjectId === currentSubjectId);
    if (subjectGrades.length === 0) {
        showToast('📭 لا توجد درجات لتصديرها في هذه المادة.');
        return;
    }

    const customFields = subject.customFields || [];
    const maxS = getSubjectMaxScore(subject);
    const headerCells = [
        'الاسم الرباعي',
        'رمز الدخول',
        'الدرجة النهائية',
        'التقدير',
        ...customFields.map(f => `${f.emoji || '🧩'} ${f.name}`),
        'الملاحظات'
    ].map(h => `<th style="border:1px solid #999;padding:8px;background:#eef2ff;">${h}</th>`).join('');

    const bodyRows = subjectGrades.map(g => {
        const pct = maxS > 0 ? (Number(g.score || 0) / maxS) * 100 : 0;
        const customCols = customFields.map(f => {
            const val = (g.customValues && g.customValues[f.id]) ? g.customValues[f.id].value : '-';
            return `<td style="border:1px solid #ccc;padding:8px;">${val || '-'}</td>`;
        }).join('');

        return `
            <tr>
                <td style="border:1px solid #ccc;padding:8px;"><strong>${g.studentName}</strong></td>
                <td style="border:1px solid #ccc;padding:8px;">${g.studentCode || '-'}</td>
                <td style="border:1px solid #ccc;padding:8px;">${g.score}</td>
                <td style="border:1px solid #ccc;padding:8px;">${getGradeEvaluation(pct)}</td>
                ${customCols}
                <td style="border:1px solid #ccc;padding:8px;">${g.note || '-'}</td>
            </tr>
        `;
    }).join('');

    const htmlDoc = `
        <html xmlns:o="urn:schemas-microsoft-com:office:office"
              xmlns:w="urn:schemas-microsoft-com:office:word"
              xmlns="http://www.w3.org/TR/REC-html40">
        <head><meta charset="utf-8"><title>${subject.name}</title></head>
        <body dir="rtl" style="font-family:'Tajawal',Arial,sans-serif;">
            <h2 style="text-align:center;">كشف درجات مادة: ${subject.name}</h2>
            <p style="text-align:center;">التدريسي: ${subject.teacher}</p>
            <table style="width:100%;border-collapse:collapse;text-align:right;">
                <thead><tr>${headerCells}</tr></thead>
                <tbody>${bodyRows}</tbody>
            </table>
        </body>
        </html>
    `;

    const blob = new Blob(['\ufeff', htmlDoc], { type: 'application/msword;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${subject.name}_grades.doc`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('📝 تم تصدير ملف الدرجات بصيغة Word');
}

function exportSubjectPDF() {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    if (!subject) return;

    const subjectGrades = appData.grades.filter(g => g.subjectId === currentSubjectId);
    if (subjectGrades.length === 0) {
        showToast('📭 لا توجد درجات لتصديرها في هذه المادة.');
        return;
    }

    const customFields = subject.customFields || [];
    const maxS = getSubjectMaxScore(subject);
    const headerCells = [
        'الاسم الرباعي',
        'رمز الدخول',
        'الدرجة النهائية',
        'التقدير',
        ...customFields.map(f => `${f.emoji || '🧩'} ${f.name}`),
        'الملاحظات'
    ].map(h => `<th style="border:1px solid #cbd5e1;padding:8px;background:#e0e7ff;color:#0f172a;">${h}</th>`).join('');

    const bodyRows = subjectGrades.map(g => {
        const pct = maxS > 0 ? (Number(g.score || 0) / maxS) * 100 : 0;
        const customCols = customFields.map(f => {
            const val = (g.customValues && g.customValues[f.id]) ? g.customValues[f.id].value : '-';
            return `<td style="border:1px solid #cbd5e1;padding:8px;">${val || '-'}</td>`;
        }).join('');

        return `
            <tr>
                <td style="border:1px solid #cbd5e1;padding:8px;"><strong>${g.studentName}</strong></td>
                <td style="border:1px solid #cbd5e1;padding:8px;" dir="ltr">${g.studentCode || '-'}</td>
                <td style="border:1px solid #cbd5e1;padding:8px;">${g.score}</td>
                <td style="border:1px solid #cbd5e1;padding:8px;">${getGradeEvaluation(pct)}</td>
                ${customCols}
                <td style="border:1px solid #cbd5e1;padding:8px;">${g.note || '-'}</td>
            </tr>
        `;
    }).join('');

    const printWin = window.open('', '_blank', 'width=900,height=700');
    if (!printWin) {
        showToast('⚠️ يرجى السماح بفتح النوافذ المنبثقة لتصدير PDF.');
        return;
    }

    printWin.document.write(`
        <!DOCTYPE html>
        <html lang="ar" dir="rtl">
        <head>
            <meta charset="utf-8">
            <title>${subject.name} - PDF</title>
            <style>
                body { font-family: 'Tajawal', Arial, sans-serif; padding: 24px; color: #0f172a; }
                h2, p { text-align: center; margin: 0 0 8px; }
                table { width: 100%; border-collapse: collapse; margin-top: 18px; text-align: right; font-size: 14px; }
                @media print { body { padding: 0; } }
            </style>
        </head>
        <body>
            <h2>كشف درجات مادة: ${subject.name}</h2>
            <p>التدريسي: ${subject.teacher}</p>
            <table>
                <thead><tr>${headerCells}</tr></thead>
                <tbody>${bodyRows}</tbody>
            </table>
            <script>
                window.onload = function() {
                    setTimeout(function() { window.print(); }, 250);
                };
            <\/script>
        </body>
        </html>
    `);
    printWin.document.close();
    showToast('📄 تم تجهيز ملف PDF للطباعة أو الحفظ');
}

// ================= النوافذ المنبثقة والحذف =================
function syncScoreFieldWithSubject(subject, currentScoreVal = '') {
    const scoreGroup = document.getElementById('modalStudentScoreGroup');
    const scoreInput = document.getElementById('modalStudentScore');
    const maxSpan = document.getElementById('modalScoreMaxSpan');
    const scaleInput = document.getElementById('modalScoreScaleInput');
    if (!subject || !scoreGroup || !scoreInput) return;

    ensureSubjectHeaderConfig(subject);
    const hiddenCols = new Set(subject.hiddenDefaultColumns || []);
    const isScoreHidden = hiddenCols.has('score');
    const maxS = getSubjectMaxScore(subject);

    scoreGroup.style.display = isScoreHidden ? 'none' : 'block';
    scoreInput.required = !isScoreHidden;
    scoreInput.setAttribute('max', String(maxS));
    if (maxSpan) maxSpan.textContent = maxS;
    if (scaleInput) scaleInput.value = maxS;
    scoreInput.value = currentScoreVal;
}

function openGradeModal() {
    const subject = appData.subjects.find(s => s.id === currentSubjectId);
    document.getElementById('gradeModalTitle').textContent = '➕ إضافة طالب ودرجته';
    document.getElementById('editGradeIndex').value = '-1';
    document.getElementById('gradeForm').reset();
    document.getElementById('modalStudentCode').value = '';
    syncScoreFieldWithSubject(subject, '');
    setPickerColor('modalStudentNote', 'default');
    buildDynamicFieldsInputs({});
    document.getElementById('gradeModal').classList.add('show');
}

function openEditGradeModal(index) {
    const g = appData.grades[index];
    const subject = appData.subjects.find(s => s.id === g.subjectId) || appData.subjects.find(s => s.id === currentSubjectId);
    const passport = ensureStudentPassport(g.studentName, false);
    const fixedCode = g.studentCode || passport.code;
    document.getElementById('gradeModalTitle').textContent = '✏️ تعديل درجة الطالب ورمزه';
    document.getElementById('editGradeIndex').value = index;
    document.getElementById('modalStudentName').value = g.studentName;
    document.getElementById('modalStudentCode').value = fixedCode;
    syncScoreFieldWithSubject(subject, g.score);
    document.getElementById('modalStudentNote').value = g.note || '';
    
    setPickerColor('modalStudentNote', g.noteColor || 'default');
    buildDynamicFieldsInputs(g.customValues || {});
    document.getElementById('gradeModal').classList.add('show');
}

function openNewSubjectModal() {
    document.getElementById('newSubjectModal').classList.add('show');
}

function closeModal(modalId) {
    document.getElementById(modalId).classList.remove('show');
}

function deleteGrade(index) {
    if (confirm('هل أنت متأكد من حذف درجة هذا الطالب نهائياً؟')) {
        appData.grades.splice(index, 1);
        selectedGradeIndices.clear();
        saveData();
        const query = (document.getElementById('teacherSearchInput')?.value || '').trim().toLowerCase();
        loadTeacherDashboard(query);
        showToast('🗑️ تم حذف الدرجة بنجاح');
    }
}

// ================= إظهار بوابة التدريسي بعد Ctrl + Alt + 0 وإدخال الرمز urukcsd =================
const TEACHER_PORTAL_UNLOCK_CODE = 'urukcsd';
const TEACHER_PORTAL_SESSION_KEY = 'teacherPortalUnlockedSession';

function restoreTeacherPortalVisibility() {
    const card = document.getElementById('teacherPortalCard');
    if (card && sessionStorage.getItem(TEACHER_PORTAL_SESSION_KEY) === '1') {
        card.classList.remove('hidden-portal');
    }
}

document.addEventListener('keydown', (e) => {
    const isCtrlOrCmd = e.ctrlKey || e.metaKey;
    const isAlt = e.altKey;
    const isZeroKey = e.code === 'Digit0' || e.code === 'Numpad0' || e.key === '0' || e.key === '٠';

    if (isCtrlOrCmd && isAlt && isZeroKey) {
        e.preventDefault();
        openTeacherUnlockModal();
    }
});

function openTeacherUnlockModal() {
    const card = document.getElementById('teacherPortalCard');
    if (card && !card.classList.contains('hidden-portal')) {
        card.classList.add('hidden-portal');
        sessionStorage.removeItem(TEACHER_PORTAL_SESSION_KEY);
        showToast('🔒 تم إخفاء بوابة التدريسي');
        return;
    }

    const input = document.getElementById('teacherUnlockInput');
    if (input) input.value = '';
    document.getElementById('teacherUnlockModal').classList.add('show');
    setTimeout(() => input && input.focus(), 100);
}

document.getElementById('teacherUnlockForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('teacherUnlockInput');
    const enteredCode = input.value.trim();

    if (enteredCode !== TEACHER_PORTAL_UNLOCK_CODE) {
        showToast('❌ الرمز غير صحيح! حاول مرة أخرى.');
        input.select();
        return;
    }

    closeModal('teacherUnlockModal');
    input.value = '';
    sessionStorage.setItem(TEACHER_PORTAL_SESSION_KEY, '1');

    const card = document.getElementById('teacherPortalCard');
    if (card) {
        card.classList.remove('hidden-portal');
        card.classList.add('scale-in');
        if (document.getElementById('homeView').classList.contains('active')) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }

    showToast('🔓 تم التحقق وإظهار بوابة التدريسي');
});

// ================= دوال مساعدة =================
function getGradeEvaluation(score) {
    if (score >= 90) return '🏆 امتياز';
    if (score >= 80) return '🌟 جيد جداً';
    if (score >= 70) return '👍 جيد';
    if (score >= 60) return '📌 متوسط';
    if (score >= 50) return '⚠️ مقبول';
    return '❌ راسب';
}

function showToast(message) {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.classList.add('show');
    setTimeout(() => {
        toast.classList.remove('show');
    }, 3200);
}
// ================= تفعيل حركة ابتلاع الحروف داخل سلة المهملات الحمراء =================
function enhanceRedDeleteBinButtons() {
    document.querySelectorAll('.btn-danger-outline, .btn-delete').forEach(btn => {
        if (btn.dataset.binEnhanced === '1') return;
        btn.dataset.binEnhanced = '1';

        const iconEl = btn.querySelector('i.fa-trash');
        if (!iconEl) return;

        iconEl.classList.add('bin-icon-part');

        const extraNodes = Array.from(btn.childNodes).filter(node => node !== iconEl);
        const textParts = extraNodes
            .map(node => node.textContent || '')
            .join(' ')
            .trim();

        if (!textParts) return;

        extraNodes.forEach(node => node.remove());

        const labelWrapper = document.createElement('span');
        labelWrapper.className = 'bin-label-part';

        Array.from(textParts).forEach((ch, idx) => {
            const span = document.createElement('span');
            span.className = 'bin-char';
            span.style.setProperty('--char-index', String(idx));
            span.textContent = ch === ' ' ? '\u00A0' : ch;
            labelWrapper.appendChild(span);
        });

        btn.appendChild(labelWrapper);
    });
}

document.addEventListener('DOMContentLoaded', () => {
    enhanceRedDeleteBinButtons();
    const observer = new MutationObserver(() => enhanceRedDeleteBinButtons());
    observer.observe(document.body, { childList: true, subtree: true });
});