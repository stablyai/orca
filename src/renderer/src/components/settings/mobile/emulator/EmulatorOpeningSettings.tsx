import { useId } from 'react'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { getEmulatorOpeningMode } from '../../../../../../shared/emulator/emulator-opening-preferences'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { MOBILE_EMULATOR_SETTING_ANCHORS } from './mobile-emulator-search'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { simulatorRuntimeLabel } from '@/lib/simulator/launch/simulator-runtime-label'

type Device = { name: string; udid: string; runtime?: string; isAvailable?: boolean }
type Props = {
  settings: GlobalSettings
  devices: Device[]
  enabled: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
}
export function EmulatorOpeningSettings({ settings, devices, enabled, updateSettings }: Props) {
  const t = useTranslate()
  const modeLabelId = useId()
  const deviceLabelId = useId()
  const mode = getEmulatorOpeningMode(settings)
  const fixed = settings.mobileEmulatorDefaultDeviceUdid ?? ''
  const selected = devices.find((device) => device.udid === fixed)
  const missing = fixed && !selected
  return (
    <>
      <SettingsRow
        id={MOBILE_EMULATOR_SETTING_ANCHORS.opening}
        alignTop
        labelId={modeLabelId}
        label={t('emulator.opening.when', 'When opening')}
        description={t(
          'emulator.opening.description',
          'Applies to new emulator tabs on this computer. Existing workspace sessions stay connected.'
        )}
        control={
          <Select
            value={mode}
            disabled={!enabled}
            onValueChange={(value) => {
              if (value === 'last-used' || value === 'ask' || value === 'specific') {
                void updateSettings({ mobileEmulatorOpeningMode: value })
              }
            }}
          >
            <SelectTrigger
              size="sm"
              aria-labelledby={modeLabelId}
              className="min-w-[min(100%,14rem)] max-w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectItem value="last-used">
                {t('emulator.opening.lastUsed', 'Last used')}
              </SelectItem>
              <SelectItem value="ask">{t('emulator.opening.ask', 'Ask every time')}</SelectItem>
              <SelectItem value="specific">
                {t('emulator.opening.specific', 'Specific device')}
              </SelectItem>
            </SelectContent>
          </Select>
        }
      />
      {mode === 'specific' && (
        <SettingsRow
          alignTop
          labelId={deviceLabelId}
          label={t('emulator.opening.fixed', 'Default device')}
          description={t(
            'emulator.opening.fixedDescription',
            'Choose an existing device. A missing or unavailable device prompts for another selection instead of starting a different platform.'
          )}
          control={
            <Select
              value={fixed}
              disabled={!enabled}
              onValueChange={(value) =>
                void updateSettings({ mobileEmulatorDefaultDeviceUdid: value })
              }
            >
              <SelectTrigger
                size="sm"
                aria-labelledby={deviceLabelId}
                className="min-w-[min(100%,14rem)] max-w-full h-auto! text-left whitespace-normal wrap-anywhere"
              >
                <SelectValue placeholder={t('emulator.opening.choose', 'Choose device')}>
                  {selected
                    ? [selected.name, simulatorRuntimeLabel(selected.runtime)]
                        .filter(Boolean)
                        .join(' · ')
                    : fixed || undefined}
                </SelectValue>
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                {missing && (
                  <SelectItem value={fixed} disabled>
                    {fixed} · {t('emulator.opening.notFound', 'Not found')}
                  </SelectItem>
                )}
                {devices.map((device) => (
                  <SelectItem
                    key={device.udid}
                    value={device.udid}
                    disabled={device.isAvailable === false}
                    textValue={device.name}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{device.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {simulatorRuntimeLabel(device.runtime) ?? device.runtime}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      )}
    </>
  )
}
