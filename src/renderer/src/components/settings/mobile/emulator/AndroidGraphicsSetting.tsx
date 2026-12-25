import { useId } from 'react'
import type { EmulatorHostPreferences } from '../../../../../../shared/emulator/emulator-host-preferences'
import { isAndroidGpuMode } from '../../../../../../shared/emulator/emulator-boot-settings'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { MOBILE_EMULATOR_SETTING_ANCHORS } from './mobile-emulator-search'

type AndroidGraphicsSettingProps = {
  settings: EmulatorHostPreferences
  enabled: boolean
  updateSettings: (updates: Partial<EmulatorHostPreferences>) => Promise<void>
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
        'Renderer for Android virtual devices Orca starts. AVD setting always follows each device’s own graphics mode. Automatic does too, except on macOS, where it uses the host GPU for devices whose mode is automatic or not set.'
      )}
      control={
        <Select
          value={settings.mobileEmulatorAndroidGpu ?? 'auto'}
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
            <SelectItem value="auto">{t('emulator.boot.gpuAuto', 'Automatic')}</SelectItem>
            <SelectItem value="avd">{t('emulator.boot.gpuAvd', 'AVD setting')}</SelectItem>
            <SelectItem value="host">{t('emulator.boot.gpuHost', 'Host GPU')}</SelectItem>
          </SelectContent>
        </Select>
      }
    />
  )
}
