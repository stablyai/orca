import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import {
  MEDIA_PAUSE_RESUME_DELAY_MAX_MS,
  MEDIA_PAUSE_START_DELAY_MAX_MS,
  mediaPauseDelayMs
} from '../../../../../shared/speech/dictation/dictation-media-pause'
import { useTranslate } from '@/i18n/use-translate'
import { NumberField, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'

const DELAY_STEP_MS = 100

type VoiceMediaPauseSettingProps = {
  voiceSettings: VoiceSettings
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
}

export function VoiceMediaPauseSetting({
  voiceSettings,
  onUpdateVoiceSettings
}: VoiceMediaPauseSettingProps): React.JSX.Element {
  const t = useTranslate()
  const enabled = voiceSettings.pauseMediaWhileDictating === true
  const milliseconds = t('components.settings.voice.mediaPause.milliseconds', 'ms')
  return (
    <>
      <SettingsSwitchRow
        label={t('components.settings.voice.mediaPause.label', 'Pause media while dictating')}
        description={t(
          'components.settings.voice.mediaPause.description',
          'Pauses music or video that is playing, then resumes it when you stop.'
        )}
        checked={enabled}
        onChange={() => onUpdateVoiceSettings({ pauseMediaWhileDictating: !enabled })}
      />
      {enabled ? (
        <SettingsGroupNestedRows className="divide-y-0 border-t-0">
          <NumberField
            label={t('components.settings.voice.mediaPause.startDelay', 'Start delay')}
            description={t(
              'components.settings.voice.mediaPause.startDelayDescription',
              'Waits after pausing before the mic starts, so the fade-out isn’t recorded.'
            )}
            value={mediaPauseDelayMs(
              voiceSettings.pauseMediaStartDelayMs,
              MEDIA_PAUSE_START_DELAY_MAX_MS
            )}
            min={0}
            max={MEDIA_PAUSE_START_DELAY_MAX_MS}
            step={DELAY_STEP_MS}
            integer
            suffix={milliseconds}
            onChange={(ms) => onUpdateVoiceSettings({ pauseMediaStartDelayMs: ms })}
          />
          <NumberField
            label={t('components.settings.voice.mediaPause.resumeDelay', 'Resume delay')}
            description={t(
              'components.settings.voice.mediaPause.resumeDelayDescription',
              'Waits after dictation stops before media plays again.'
            )}
            value={mediaPauseDelayMs(
              voiceSettings.pauseMediaResumeDelayMs,
              MEDIA_PAUSE_RESUME_DELAY_MAX_MS
            )}
            min={0}
            max={MEDIA_PAUSE_RESUME_DELAY_MAX_MS}
            step={DELAY_STEP_MS}
            integer
            suffix={milliseconds}
            onChange={(ms) => onUpdateVoiceSettings({ pauseMediaResumeDelayMs: ms })}
          />
        </SettingsGroupNestedRows>
      ) : null}
    </>
  )
}
