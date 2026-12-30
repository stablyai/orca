import { useCallback, useEffect, useRef, useState } from 'react'
import { ListRow } from '../components/list/ListGroup'
import type { Translate } from '../i18n/mobile-i18n'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import {
  DICTATION_ENGINE_PREFERENCES,
  type DictationEnginePreference
} from '../mobile-web-shell/bridge/native-capabilities/bridge-speech-verbs'
import { hostOs, type HostOs } from '../platform/host-os'
import { onDeviceSpeechLocale } from '../platform/speech/on-device-speech-locale'
import {
  downloadPhoneSpeech,
  hasPhoneSpeech,
  loadSpeechPreference,
  readPhoneSpeech,
  saveSpeechPreference
} from './phone-speech'
import type { PhoneSpeechStatus } from './phone-speech-status'
import { SettingsNote, SettingsSection } from './settings-screen-frame'

type PreferenceRequest = 'load' | DictationEnginePreference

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

// A shell built before on-device speech has nothing to choose between.
export function voiceTranscribeOnShown(): boolean {
  return hasPhoneSpeech()
}

// Where dictation is transcribed: on this phone, on the paired computer, or the phone when it can. Phone-only, so it shows without a computer.
export function VoiceTranscribeOnSection() {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const [preference, setPreference] = useState<DictationEnginePreference | null>(null)
  const [retry, setRetry] = useState<PreferenceRequest | null>(null)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const [phone, setPhone] = useState<PhoneSpeech | null>(null)
  // Progress events and the download's promise arrive apart; a late event must not reopen a finished download.
  const downloadingRef = useRef(false)
  const supported = voiceTranscribeOnShown()

  // A busy speech service shows as checking and is asked again while this screen is open; it is never read as unsupported.
  const readPhone = useCallback(async () => {
    const status = await readPhoneSpeech(onDeviceSpeechLocale()).catch(() => 'unsupported' as const)
    setPhone({ status })
  }, [])

  // Keyed on the state object: each busy answer is a new one, so it schedules the next check.
  useEffect(() => {
    if (phone?.status !== 'checking') {
      return
    }
    const recheck = setTimeout(() => void readPhone(), PHONE_SPEECH_RECHECK_MS)
    return () => clearTimeout(recheck)
  }, [phone, readPhone])

  const updatePreference = useCallback(async (request: PreferenceRequest) => {
    if (inFlight.current) {
      return
    }
    inFlight.current = true
    setBusy(true)
    setRetry(null)
    try {
      if (request === 'load') {
        setPreference(await loadSpeechPreference())
      } else {
        await saveSpeechPreference(request)
        setPreference(request)
      }
    } catch {
      setRetry(request)
    }
    inFlight.current = false
    setBusy(false)
  }, [])

  useEffect(() => {
    if (supported) {
      void updatePreference('load')
      void readPhone()
    }
  }, [readPhone, supported, updatePreference])

  if (!supported) {
    return null
  }

  const choices = {
    automatic: t('settings.voiceTranscribeOn.automatic', 'Automatic'),
    phone: t('settings.voiceTranscribeOn.phone', 'This phone'),
    computer: t('settings.voiceTranscribeOn.computer', 'Computer')
  }

  const downloadTitle = t('settings.voiceTranscribeOn.download', 'Download for this phone')
  const downloadSize = downloadSizeText(t, onDeviceSpeechLocale(), intlLocale)

  const download = () => {
    if (downloadingRef.current) {
      return
    }
    downloadingRef.current = true
    setPhone({ status: 'downloading', progress: 0 })
    void downloadPhoneSpeech(onDeviceSpeechLocale(), (progress) => {
      if (downloadingRef.current) {
        setPhone({ status: 'downloading', progress })
      }
    })
      .catch(() => {})
      .then(() => {
        downloadingRef.current = false
        return readPhone()
      })
  }

  return (
    <SettingsSection
      radioGroup
      title={t('settings.voiceTranscribeOn.heading', 'Transcribe on')}
      footer={
        retry ? (
          <SettingsNote error>
            {retry === 'load'
              ? t('settings.voiceSettingsScreen.loadFailed', 'Failed to load voice settings')
              : t('dictation.setup.updateFailed', 'Failed to update dictation settings')}
          </SettingsNote>
        ) : (
          t('settings.voiceTranscribeOn.footer', 'Automatic uses this phone when it can.')
        )
      }
    >
      {DICTATION_ENGINE_PREFERENCES.map((choice) => (
        <ListRow
          key={choice}
          title={choices[choice]}
          subtitle={choice === 'phone' ? phoneStatusText(phone, t, intlLocale) : undefined}
          selected={preference === choice}
          busy={busy}
          disabled={
            (preference === null && retry === null) ||
            (choice === 'phone' && phone?.status === 'unsupported')
          }
          onPress={() => void updatePreference(choice)}
        />
      ))}
      {retry ? (
        <ListRow
          key="retry"
          title={t('common.retry', 'Retry')}
          value={retry === 'load' ? undefined : choices[retry]}
          disabled={retry === 'phone' && phone?.status === 'unsupported'}
          accent
          onPress={() => void updatePreference(retry)}
        />
      ) : null}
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
  )
}
