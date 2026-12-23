import { useId } from 'react'
import { Play, Square } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { Button } from '../../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import {
  playReplySpeech,
  stopReplySpeech,
  useReplySpeech
} from '../../native-chat/voice-call/reply-speech-player'
import {
  automaticSpeechVoice,
  hasNaturalSpeechVoice,
  replySpeechLanguage,
  DEFAULT_REPLY_SPEECH_RATE,
  speechVoicesForPicker
} from '../../native-chat/voice-call/reply-speech-voice'
import {
  readReplySpeechVoice,
  useSpeechVoices
} from '../../native-chat/voice-call/voice-call-speech-playback'

const AUTO_VOICE = 'auto'
// The shared player's key for the preview, so a reply being read stops when it starts.
const PREVIEW_KEY = 'voice-settings-preview'
const RATE_CHOICES = [0.75, 1, 1.25, 1.5] as const

/** How a bot voice call speaks its replies: which system voice, and how fast. */
export function VoiceCallSettings({
  voiceSettings,
  onUpdateVoiceSettings
}: {
  voiceSettings: VoiceSettings
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const voiceLabelId = useId()
  const rateLabelId = useId()
  const { i18n } = useTranslation()
  const voices = useSpeechVoices()
  const appLanguage = i18n.resolvedLanguage ?? i18n.language
  const language = replySpeechLanguage(voiceSettings, appLanguage)
  const automatic = automaticSpeechVoice(voices, language)
  // A saved rate between the choices shows as the nearest one.
  const savedRate = voiceSettings.callReplyRate ?? DEFAULT_REPLY_SPEECH_RATE
  const rate = RATE_CHOICES.reduce((best, choice) =>
    Math.abs(choice - savedRate) < Math.abs(best - savedRate) ? choice : best
  )
  const saved = voices.some((voice) => voice.voiceURI === voiceSettings.callReplyVoice)
  const previewing = useReplySpeech().key === PREVIEW_KEY
  const previewLabel = previewing
    ? t('components.settings.voice.call.stopPreview', 'Stop preview')
    : t('components.settings.voice.call.preview', 'Preview voice')
  const togglePreview = (): void => {
    if (previewing) {
      stopReplySpeech(PREVIEW_KEY)
      return
    }
    // The same choice a call and Read aloud make, so the preview sounds like them.
    const { voice, rate: previewRate } = readReplySpeechVoice()
    void playReplySpeech(
      PREVIEW_KEY,
      t(
        'components.settings.voice.call.previewText',
        'Hi! This is how I will read my replies to you.'
      ),
      voice,
      previewRate
    )
  }

  return (
    <SettingsGroup
      title={t('components.settings.voice.call.title', 'Voice calls')}
      description={t(
        'components.settings.voice.call.description',
        "Talk with a bot in its chat: start a call beside the microphone, and the bot's replies are read aloud."
      )}
    >
      <SettingsRow
        label={t('components.settings.voice.call.voice', 'Reply voice')}
        description={
          voices.length === 0
            ? t(
                'components.settings.voice.call.noVoices',
                'This computer offers no system voices, so voice calls are off.'
              )
            : // The download path below is macOS's.
              getShortcutPlatform() !== 'darwin' || hasNaturalSpeechVoice(voices, language)
              ? t(
                  'components.settings.voice.call.voiceShort',
                  'A system voice. Automatic picks one for your dictation language.'
                )
              : t(
                  'components.settings.voice.call.getBetterVoices',
                  'For a more natural voice, download a Premium or Enhanced one in System Settings > Accessibility > Spoken Content > System Voice > Manage Voices.'
                )
        }
        labelId={voiceLabelId}
        control={
          <div className="flex items-center gap-1">
            <Select
              disabled={voices.length === 0}
              value={saved ? voiceSettings.callReplyVoice : AUTO_VOICE}
              onValueChange={(value) =>
                onUpdateVoiceSettings({
                  callReplyVoice: value === AUTO_VOICE ? undefined : value
                })
              }
            >
              <SelectTrigger size="sm" className="min-w-44" aria-labelledby={voiceLabelId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={AUTO_VOICE}>
                  {automatic
                    ? t('components.settings.voice.call.automaticNamed', 'Automatic ({{name}})', {
                        name: automatic.name
                      })
                    : t('components.settings.voice.call.automatic', 'Automatic')}
                </SelectItem>
                {/* Best first; macOS's joke voices (Albert, Zarvox, ...) last. */}
                {speechVoicesForPicker(voices).map((voice) => (
                  <SelectItem key={voice.voiceURI} value={voice.voiceURI}>
                    {`${voice.name} (${voice.lang})`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={voices.length === 0}
              aria-label={previewLabel}
              title={previewLabel}
              onClick={togglePreview}
            >
              {previewing ? <Square className="size-3.5" /> : <Play className="size-3.5" />}
            </Button>
          </div>
        }
      />
      <SettingsRow
        label={t('components.settings.voice.call.rate', 'Speaking speed')}
        description={t('components.settings.voice.call.rateShort', 'How fast replies are read.')}
        labelId={rateLabelId}
        control={
          // Phones get this speed from the voice server too, so it needs no system voice here.
          <Select
            value={String(rate)}
            onValueChange={(value) => onUpdateVoiceSettings({ callReplyRate: Number(value) })}
          >
            <SelectTrigger size="sm" className="min-w-24" aria-labelledby={rateLabelId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RATE_CHOICES.map((choice) => (
                <SelectItem key={choice} value={String(choice)}>
                  {`${choice}×`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </SettingsGroup>
  )
}
