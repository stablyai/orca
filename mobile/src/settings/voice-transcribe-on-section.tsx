import { useCallback, useEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import {
  addExpoTwoWayAudioEventListener,
  hasNativeSpeech,
  speechAvailability,
  speechDownload,
  type SpeechAvailabilityStatus
} from '@orca/expo-two-way-audio'
import { ListRow } from '../components/list/ListGroup'
import { PickerModal } from '../components/sheets/PickerModal'
import { DICTATION_LANGUAGES } from '../../../src/shared/speech/models/dictation-language'
import type { Translate } from '../i18n/mobile-i18n'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import type { DictationEnginePreference } from '../mobile-web-shell/bridge/native-capabilities/bridge-speech-verbs'
import { DICTATION_LANGUAGE_PHONE } from '../platform/speech/dictation-language-choice'
import { dictationLanguageName } from '../platform/speech/dictation-language-names'
import { isSpeechBusyError } from '../platform/speech/native-speech'
import {
  activeSpeechDownload,
  startSpeechDownload
} from '../platform/speech/speech-download-tracker'
import { onDeviceSpeechLocale } from '../platform/speech/on-device-speech-locale'
import {
  DEFAULT_DICTATION_ENGINE_PREFERENCE,
  loadDictationEnginePreference,
  saveDictationEnginePreference
} from '../storage/dictation-engine-preference'
import {
  loadDictationLanguage,
  saveDictationLanguage
} from '../storage/dictation-language-preference'
import { SettingsSection } from './settings-screen-frame'

type PhoneSpeech =
  | { status: SpeechAvailabilityStatus | 'checking' }
  | { status: 'downloading'; progress: number }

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
const PHONE_SPEECH_EN_DOWNLOAD_MB: Partial<Record<typeof Platform.OS, number>> = {
  ios: 450,
  android: 65
}

function downloadSizeText(t: Translate, locale: string, intlLocale: string): string | undefined {
  const size = /^en(-|$)/i.test(locale) ? PHONE_SPEECH_EN_DOWNLOAD_MB[Platform.OS] : undefined
  return size === undefined
    ? undefined
    : t('settings.voiceTranscribeOn.downloadSize', 'About {{size}} MB', {
        size: size.toLocaleString(intlLocale)
      })
}

const PHONE_SPEECH_RECHECK_MS = 3_000

// A shell built before on-device speech has nothing to choose between.
export function voiceTranscribeOnShown(): boolean {
  return hasNativeSpeech()
}

// Where dictation is transcribed: on this phone, on the paired computer, or the phone when it can. Phone-only, so it shows without a computer.
export function VoiceTranscribeOnSection() {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const [preference, setPreference] = useState<DictationEnginePreference>(
    DEFAULT_DICTATION_ENGINE_PREFERENCE
  )
  // Null until the saved choice is read, so the first status check asks about the right language.
  const [language, setLanguage] = useState<string | null>(null)
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false)
  const [phone, setPhone] = useState<PhoneSpeech | null>(null)
  // A slow answer about the language chosen before this one must not overwrite the current status.
  const readSeq = useRef(0)
  const supported = voiceTranscribeOnShown()
  const speechLocale = onDeviceSpeechLocale(language ?? DICTATION_LANGUAGE_PHONE)
  // Late download events and completions compare against the language shown now, not the one they started in.
  const speechLocaleRef = useRef(speechLocale)
  speechLocaleRef.current = speechLocale

  // A busy speech service shows as checking and is asked again while this screen is open; it is never read as unsupported.
  const readPhone = useCallback(async () => {
    const seq = ++readSeq.current
    try {
      const available = await speechAvailability(speechLocale)
      if (seq !== readSeq.current) {
        return
      }
      // A download this screen did not start (it was reopened or the language changed) still owns the row until it ends.
      const running = activeSpeechDownload()
      if (running !== null) {
        void running.done.then(() =>
          speechLocaleRef.current === speechLocale ? readPhone() : undefined
        )
        if (running.locale === speechLocale) {
          setPhone({ status: 'downloading', progress: 0 })
          return
        }
      }
      setPhone({ status: available.status })
    } catch (error) {
      if (seq === readSeq.current) {
        setPhone({ status: isSpeechBusyError(error) ? 'checking' : 'unsupported' })
      }
    }
  }, [speechLocale])

  // Keyed on the state object: each busy answer is a new one, so it schedules the next check.
  useEffect(() => {
    if (phone?.status !== 'checking') {
      return
    }
    const recheck = setTimeout(() => void readPhone(), PHONE_SPEECH_RECHECK_MS)
    return () => clearTimeout(recheck)
  }, [phone, readPhone])

  useEffect(() => {
    if (!supported) {
      return
    }
    void loadDictationEnginePreference().then(setPreference)
    void loadDictationLanguage().then((saved) => setLanguage((chosen) => chosen ?? saved))
    const progress = addExpoTwoWayAudioEventListener('onSpeechDownloadProgress', (event) => {
      // Only one download runs app-wide, so its events are this row's exactly when it is for the language shown.
      if (activeSpeechDownload()?.locale !== speechLocaleRef.current) {
        return
      }
      setPhone({ status: 'downloading', progress: Math.min(1, Math.max(0, event.fraction)) })
    })
    return () => progress.remove()
  }, [supported])

  // Asks again whenever the language changes, so the row never describes the previous one.
  useEffect(() => {
    if (supported && language !== null) {
      void readPhone()
    }
  }, [language, readPhone, supported])

  if (!supported) {
    return null
  }

  const choose = (next: DictationEnginePreference) => {
    setPreference(next)
    void saveDictationEnginePreference(next).catch(() => {})
  }

  const chooseLanguage = (next: string) => {
    if (next === language) {
      return
    }
    setLanguage(next)
    setPhone({ status: 'checking' })
    void saveDictationLanguage(next).catch(() => {})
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

  const otherDownloadRunning = (activeSpeechDownload()?.locale ?? speechLocale) !== speechLocale
  const downloadSubtitle = otherDownloadRunning
    ? t(
        'settings.voiceTranscribeOn.downloadWaiting',
        'Another language is downloading. Wait for it to finish.'
      )
    : downloadSize

  const download = () => {
    const started = startSpeechDownload(speechLocale, speechDownload)
    if (started === null) {
      return
    }
    setPhone({ status: 'downloading', progress: 0 })
    void started.done.then(() =>
      speechLocaleRef.current === speechLocale ? readPhone() : undefined
    )
  }

  return (
    <>
      <SettingsSection
        radioGroup
        title={t('settings.voiceTranscribeOn.heading', 'Transcribe on')}
        footer={t('settings.voiceTranscribeOn.footer', 'Automatic uses this phone when it can.')}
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
            subtitle={downloadSubtitle}
            // The row's default label is its title alone; screen readers need the size before the tap too.
            accessibilityLabel={
              downloadSubtitle ? `${downloadTitle}, ${downloadSubtitle}` : downloadTitle
            }
            busy={phone.status === 'downloading'}
            disabled={otherDownloadRunning}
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
