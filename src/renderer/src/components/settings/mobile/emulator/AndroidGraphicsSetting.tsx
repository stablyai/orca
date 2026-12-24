import { useId } from 'react'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { isAndroidGpuMode } from '../../../../../../shared/emulator/emulator-boot-settings'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { MOBILE_EMULATOR_SETTING_ANCHORS } from './mobile-emulator-search'

type AndroidGraphicsSettingProps = {
  settings: GlobalSettings
  enabled: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
}

export function AndroidGraphicsSetting({
  settings,
  enabled,
  updateSettings
}: AndroidGraphicsSettingProps) {
  const t = useTranslate()
  const labelId = useId()
  return (
    <SettingsRow
      id={MOBILE_EMULATOR_SETTING_ANCHORS.androidGpu}
      alignTop
      labelId={labelId}
      label={t('emulator.boot.androidGpu', 'Android graphics')}
      description={t(
        'emulator.boot.androidGpuDescription',
        'Renderer for Android virtual devices Orca starts. AVD setting follows each device’s own graphics mode, which can be the host GPU or software. Automatic uses the host GPU on macOS and the AVD setting on Windows and Linux.'
      )}
      control={
        <Select
          value={settings.mobileEmulatorAndroidGpu ?? 'avd'}
          disabled={!enabled}
          onValueChange={(value) => {
            if (isAndroidGpuMode(value)) {
              void updateSettings({ mobileEmulatorAndroidGpu: value })
            }
          }}
        >
          <SelectTrigger
            size="sm"
            aria-labelledby={labelId}
            className="min-w-[min(100%,14rem)] max-w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            <SelectItem value="avd">{t('emulator.boot.gpuAvd', 'AVD setting')}</SelectItem>
            <SelectItem value="auto">{t('emulator.boot.gpuAuto', 'Automatic')}</SelectItem>
            <SelectItem value="host">{t('emulator.boot.gpuHost', 'Host GPU')}</SelectItem>
          </SelectContent>
        </Select>
      }
    />
  )
}
