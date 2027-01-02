import { useCallback, useEffect, useRef, useState } from 'react'
import { ListRow } from '../components/list/ListGroup'
import { PickerModal } from '../components/sheets/PickerModal'
import { DICTATION_LANGUAGES } from '#shared/speech/models/dictation-language'
import type { Translate } from '../i18n/mobile-i18n'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import type { DictationEnginePreference } from '../mobile-web-shell/bridge/native-capabilities/bridge-speech-verbs'
import { hostOs, type HostOs } from '../platform/host-os'
import { DICTATION_LANGUAGE_PHONE } from '../platform/speech/dictation-language-choice'
import { dictationLanguageName } from '../platform/speech/dictation-language-names'
import { onDeviceSpeechLocale } from '../platform/speech/on-device-speech-locale'
import { triggerError } from '../platform/haptics/haptics'
import { DEFAULT_DICTATION_ENGINE_PREFERENCE } from '../storage/dictation-engine-preference'
import {
  downloadPhoneSpeech,
  hasPhoneSpeech,
  loadSpeechLanguage,
  loadSpeechPreference,
  readPhoneSpeech,
  saveSpeechLanguage,
  saveSpeechPreference
} from './phone-speech'
import type { PhoneSpeechStatus } from './phone-speech-status'
import { Presence } from '../components/motion/AutoHeight'
import { SettingsNote, SettingsSection } from './settings-screen-frame'

type PhoneSpeech = { status: PhoneSpeechStatus } | { status: 'downloading'; progress: number }

function phoneStatusText(
  phone: PhoneSpeech | null,
  t: Translate,
  intlLocale: string
): string | undefined {
  switch (phone?.status) {
    case undefined:
      return undefined
    case 'checking':
      return t('settings.voiceTranscribeOn.phoneChecking', 'Checking…')
    case 'ready':
      return t('settings.voiceTranscribeOn.phoneReady', 'Ready on this phone')
    case 'needs-download':
      return t('settings.voiceTranscribeOn.phoneNeedsDownload', 'Needs a language download')
    case 'downloading':
      return t('settings.voiceTranscribeOn.phoneDownloading', 'Downloading… {{progress}}%', {
        progress: Math.round(phone.progress * 100).toLocaleString(intlLocale)
      })
    case 'unsupported':
      // Covers an unsupported language and a phone or OS that can't run the recognizer.
      return t('settings.voiceTranscribeOn.phoneUnsupported', 'Not available on this phone')
  }
}

// Assets are only ever downloaded on this tap, so say the size first when we know it. The OS reports none up front;
// these were measured for en-US only (iOS 456 MB, Android's system pack 63 MB), so other languages show no size.
const PHONE_SPEECH_EN_DOWNLOAD_MB: Partial<Record<HostOs, number>> = {
  ios: 450,
  android: 65
}

function downloadSizeText(t: Translate, locale: string, intlLocale: string): string | undefined {
  const size = /^en(-|$)/i.test(locale) ? PHONE_SPEECH_EN_DOWNLOAD_MB[hostOs()] : undefined
  return size === undefined
    ? undefined
    : t('settings.voiceTranscribeOn.downloadSize', 'About {{size}} MB', {
        size: size.toLocaleString(intlLocale)
      })
}

const PHONE_SPEECH_RECHECK_MS = 3_000
// A download running on the phone has no event for the page, so its progress is asked for.
const PHONE_SPEECH_PROGRESS_MS = 500

// A shell built before on-device speech has nothing to choose between.
function voiceTranscribeOnShown(): boolean {
  return hasPhoneSpeech()
}

// Where dictation is transcribed: on this phone, on the paired computer, or the phone when it can. Phone-only, so it shows without a computer.
export function VoiceTranscribeOnSection() {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  // Null until read, so the check never sits on a choice that isn't the person's.
  const [preference, setPreference] = useState<DictationEnginePreference | null>(null)
  const savedPreference = useRef<DictationEnginePreference>(DEFAULT_DICTATION_ENGINE_PREFERENCE)
  const latestChoice = useRef(0)
  const [failed, setFailed] = useState<'save' | 'download' | null>(null)
  // Null until the saved choice is read, so the first status check asks about the right language.
  const [language, setLanguage] = useState<string | null>(null)
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false)
  const [phone, setPhone] = useState<PhoneSpeech | null>(null)
  // A slow answer about the language chosen before this one must not overwrite the current status.
  const readSeq = useRef(0)
  const supported = voiceTranscribeOnShown()
  const speechLocale = onDeviceSpeechLocale(language ?? DICTATION_LANGUAGE_PHONE)

  // A busy speech service shows as checking and is asked again while this screen is open; it is never read as unsupported.
  // The phone owns downloads: one running for this language, started by this screen or an earlier one, comes back as progress.
  const readPhone = useCallback(async () => {
    const seq = ++readSeq.current
    const reading = await readPhoneSpeech(speechLocale).catch(
      () => ({ status: 'unsupported', downloaded: null }) as const
    )
    if (seq !== readSeq.current) {
      return
    }
    setPhone(
      reading.downloaded === null
        ? { status: reading.status }
        : { status: 'downloading', progress: reading.downloaded }
    )
  }, [speechLocale])

  // Keyed on the state object: each answer is a new one, so it schedules the next check.
  useEffect(() => {
    if (phone?.status !== 'checking' && phone?.status !== 'downloading') {
      return
    }
    const recheck = setTimeout(
      () => void readPhone(),
      phone.status === 'checking' ? PHONE_SPEECH_RECHECK_MS : PHONE_SPEECH_PROGRESS_MS
    )
    return () => clearTimeout(recheck)
  }, [phone, readPhone])

  useEffect(() => {
    if (!supported) {
      return
    }
    void loadSpeechPreference()
      .catch(() => DEFAULT_DICTATION_ENGINE_PREFERENCE)
      .then((stored) => {
        savedPreference.current = stored
        setPreference(stored)
      })
    void loadSpeechLanguage()
      .catch(() => DICTATION_LANGUAGE_PHONE)
      .then((saved) => setLanguage((chosen) => chosen ?? saved))
  }, [supported])

  // Asks again whenever the language changes, so the row never describes the previous one.
  useEffect(() => {
    if (supported && language !== null) {
      void readPhone()
    }
  }, [language, readPhone, supported])

  if (!supported || preference === null) {
    return null
  }

  const choose = (next: DictationEnginePreference) => {
    const choice = ++latestChoice.current
    setPreference(next)
    setFailed(null)
    void saveSpeechPreference(next).then(
      () => {
        savedPreference.current = next
      },
      () => {
        if (choice === latestChoice.current) {
          triggerError()
          setPreference(savedPreference.current)
          setFailed('save')
        }
      }
    )
  }

  const chooseLanguage = (next: string) => {
    if (next === language) {
      return
    }
    setLanguage(next)
    setPhone({ status: 'checking' })
    void saveSpeechLanguage(next).catch(() => {})
  }

  const languageTitle = t('settings.voiceLanguage.title', 'Language')
  const phoneLanguage = t('settings.voiceLanguage.phone', 'Phone language')
  const languageOptions = [
    { value: DICTATION_LANGUAGE_PHONE, label: phoneLanguage },
    ...DICTATION_LANGUAGES.map((code) => ({
      value: code,
      label: dictationLanguageName(code)
    })).sort((a, b) => a.label.localeCompare(b.label, intlLocale))
  ]
  const chosenLanguage = language ?? DICTATION_LANGUAGE_PHONE

  const downloadTitle = t('settings.voiceTranscribeOn.download', 'Download for this phone')
  const downloadSize = downloadSizeText(t, speechLocale, intlLocale)

  // The phone refuses a second request for a language already downloading or waiting on the OS, so a repeated tap is harmless.
  const download = () => {
    setFailed(null)
    setPhone({ status: 'downloading', progress: 0 })
    void downloadPhoneSpeech(speechLocale)
      .catch((): 'failed' => 'failed')
      .then((outcome) => {
        if (outcome === 'failed') {
          triggerError()
          setFailed('download')
        }
        return readPhone()
      })
  }

  return (
    <>
      <SettingsSection
        radioGroup
        title={t('settings.voiceTranscribeOn.heading', 'Transcribe on')}
        footer={
          <>
            <SettingsNote>
              {t('settings.voiceTranscribeOn.footer', 'Automatic uses this phone when it can.')}
            </SettingsNote>
            <Presence>
              {failed ? (
                <SettingsNote error>
                  {failed === 'save'
                    ? t(
                        'settings.voiceTranscribeOn.saveFailed',
                        'Your choice wasn’t saved. Try again.'
                      )
                    : t(
                        'settings.voiceTranscribeOn.downloadFailed',
                        'The language didn’t download. Check your connection and try again.'
                      )}
                </SettingsNote>
              ) : null}
            </Presence>
          </>
        }
      >
        <ListRow
          key="automatic"
          title={t('settings.voiceTranscribeOn.automatic', 'Automatic')}
          selected={preference === 'automatic'}
          onPress={() => choose('automatic')}
        />
        <ListRow
          key="phone"
          title={t('settings.voiceTranscribeOn.phone', 'This phone')}
          subtitle={phoneStatusText(phone, t, intlLocale)}
          selected={preference === 'phone'}
          disabled={phone?.status === 'unsupported'}
          onPress={() => choose('phone')}
        />
        <ListRow
          key="computer"
          title={t('settings.voiceTranscribeOn.computer', 'Computer')}
          selected={preference === 'computer'}
          onPress={() => choose('computer')}
        />
        {phone?.status === 'needs-download' || phone?.status === 'downloading' ? (
          <ListRow
            key="download"
            title={downloadTitle}
            subtitle={downloadSize}
            // The row's default label is its title alone; screen readers need the size before the tap too.
            accessibilityLabel={downloadSize ? `${downloadTitle}, ${downloadSize}` : downloadTitle}
            busy={phone.status === 'downloading'}
            onPress={download}
          />
        ) : null}
      </SettingsSection>
      <SettingsSection
        footer={t(
          'settings.voiceLanguage.footer',
          'The language this phone transcribes. Automatic uses the computer when this phone cannot, and the computer uses its own dictation language.'
        )}
      >
        <ListRow
          key="language"
          title={languageTitle}
          value={languageOptions.find((option) => option.value === chosenLanguage)?.label}
          picker
          onPress={() => setLanguagePickerOpen(true)}
        />
      </SettingsSection>
      <PickerModal<string>
        visible={languagePickerOpen}
        title={languageTitle}
        options={languageOptions}
        selected={chosenLanguage}
        searchable
        onSelect={chooseLanguage}
        onClose={() => setLanguagePickerOpen(false)}
      />
    </>
  )
}
