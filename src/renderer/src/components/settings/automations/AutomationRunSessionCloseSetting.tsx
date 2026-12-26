import type React from 'react'
import { useId } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { RUN_SESSION_CLOSE_CHOICES } from '../../../../../shared/automations/history/automation-run-session'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { formatRunSessionMinutes } from '../../automations/run-session/run-session-close-format'

type AutomationRunSessionCloseSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
  /** The host that runs the automations reads these defaults. */
  hostScope: SettingsHostScope
  settingKey: 'automationRunIdleCloseMinutes' | 'automationRunWaitingCloseMinutes'
  title: string
  description: string
}

export function AutomationRunSessionCloseSetting({
  settings,
  updateSettings,
  hostScope,
  settingKey,
  title,
  description
}: AutomationRunSessionCloseSettingProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const labelId = useId()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    settingKey,
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const minutes = setting.state === 'ready' ? setting.value : null
  // Keep a hand-edited value selectable rather than showing a blank trigger.
  const options: readonly number[] =
    minutes === null || RUN_SESSION_CLOSE_CHOICES.some((choice) => choice === minutes)
      ? RUN_SESSION_CLOSE_CHOICES
      : [minutes, ...RUN_SESSION_CLOSE_CHOICES]
  return (
    <SettingsRow
      label={title}
      description={
        setting.state === 'unsupported' ? getHostSettingUnsupportedNote(hostLabel, t) : description
      }
      labelId={labelId}
      control={
        <Select
          value={minutes === null ? '' : String(minutes)}
          disabled={minutes === null || !hostScope.available}
          onValueChange={(value) => void update(Number(value))}
        >
          <SelectTrigger size="sm" className="min-w-32" aria-labelledby={labelId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((choice) => (
              <SelectItem key={choice} value={String(choice)}>
                {formatRunSessionMinutes(choice, t, intlLocale)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
