import { useId } from 'react'
import { toast } from 'sonner'
import type { VoiceSettings } from '#shared/speech/speech-types'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { Button } from '../../ui/button'
import { Switch } from '../../ui/switch'
import { SettingsRow } from '../form-controls/SettingsFormControls'

type VoiceKeepRecordingsSettingProps = {
  voiceSettings: VoiceSettings
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
}

function openRecordingsFolder(): void {
  void window.api.speech
    .openDictationRecordings()
    .catch(() =>
      toast.error(
        translate(
          'components.settings.voice.keepRecordings.openFailed',
          "The recordings folder couldn't be opened."
        )
      )
    )
}

export function VoiceKeepRecordingsSetting({
  voiceSettings,
  onUpdateVoiceSettings
}: VoiceKeepRecordingsSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const labelId = useId()
  const descriptionId = useId()
  // A paired browser can't save files on this computer.
  if (isWebClientLocation()) {
    return null
  }

  return (
    <SettingsRow
      label={t('components.settings.voice.keepRecordings.label', 'Keep recordings')}
      description={t(
        'components.settings.voice.keepRecordings.description',
        "Saves each dictation's audio and text on this computer until you delete them."
      )}
      labelId={labelId}
      descriptionId={descriptionId}
      control={
        <div className="flex items-center gap-3">
          <Button variant="outline" size="sm" onClick={openRecordingsFolder}>
            {t('components.settings.voice.keepRecordings.openFolder', 'Open folder')}
          </Button>
          <Switch
            aria-labelledby={labelId}
            aria-describedby={descriptionId}
            checked={voiceSettings.keepRecordings === true}
            onCheckedChange={(keepRecordings) => onUpdateVoiceSettings({ keepRecordings })}
          />
        </div>
      }
    />
  )
}
