import { useId } from 'react'
import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import { useTranslate } from '@/i18n/use-translate'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import {
  pickSpeechVoice,
  useSpeechVoices
} from '../../native-chat/voice-call/voice-call-speech-playback'

const AUTO_VOICE = 'auto'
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
  const voices = useSpeechVoices()
  const automatic = pickSpeechVoice(voices, undefined, voiceSettings.dictationLanguage)
  const saved = voices.some((voice) => voice.voiceURI === voiceSettings.callReplyVoice)
  const rate = voiceSettings.callReplyRate ?? 1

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
            : t(
                'components.settings.voice.call.voiceShort',
                'A system voice. Automatic picks one for your dictation language.'
              )
        }
        labelId={voiceLabelId}
        control={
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
              {voices.map((voice) => (
                <SelectItem key={voice.voiceURI} value={voice.voiceURI}>
                  {`${voice.name} (${voice.lang})`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      <SettingsRow
        label={t('components.settings.voice.call.rate', 'Speaking speed')}
        description={t('components.settings.voice.call.rateShort', 'How fast replies are read.')}
        labelId={rateLabelId}
        control={
          <Select
            disabled={voices.length === 0}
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
