import type React from 'react'
import { useId } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  USAGE_LIMIT_WARNING_ACTIONS,
  USAGE_LIMIT_WARNING_OFF,
  USAGE_LIMIT_WARNING_PERCENT_CHOICES,
  type UsageLimitWarningAction
} from '#shared/native-chat/settings/native-chat-usage-limit-warning'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

function percentLabel(percent: number, t: Translate): string {
  return percent === USAGE_LIMIT_WARNING_OFF
    ? t('components.settings.nativeChat.usageLimitWarningNever', 'Never')
    : t('components.settings.nativeChat.usageLimitWarningPercentLeft', '{{percent}}% left', {
        percent
      })
}

function actionCopy(action: UsageLimitWarningAction, t: Translate) {
  return action === 'stop'
    ? {
        label: t('components.settings.nativeChat.usageLimitWarningStop', 'Finish up and stop'),
        description: t(
          'components.settings.nativeChat.usageLimitWarningStopCopy',
          'Agents wrap up cleanly and end their turn. Orca asks them to continue after the limit resets.'
        )
      }
    : {
        label: t('components.settings.nativeChat.usageLimitWarningKeepGoing', 'Keep going'),
        description: t(
          'components.settings.nativeChat.usageLimitWarningKeepGoingCopy',
          'Agents note what is done and what is next, then carry on until the limit.'
        )
      }
}

type NativeChatUsageLimitWarningSettingProps = {
  settings: GlobalSettings
  /** The host whose chats are warned. */
  hostScope: SettingsHostScope
  title: string
  description: string
}

export function NativeChatUsageLimitWarningSetting({
  settings,
  hostScope,
  title,
  description
}: NativeChatUsageLimitWarningSettingProps): React.JSX.Element {
  const t = useTranslate()
  const percentLabelId = useId()
  const actionLabelId = useId()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const host = {
    owner: hostScope.target,
    available: hostScope.available,
    localSettings: settings,
    // The throwing variant, so a failed local save shows the toast instead of only logging.
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  }
  const percentSetting = useHostSetting({
    ...host,
    settingKey: 'nativeChatUsageLimitWarningPercent'
  })
  const actionSetting = useHostSetting({ ...host, settingKey: 'nativeChatUsageLimitWarningAction' })
  const percent = percentSetting.setting.state === 'ready' ? percentSetting.setting.value : null
  const action = actionSetting.setting.state === 'ready' ? actionSetting.setting.value : null
  // Keep a hand-edited value selectable rather than showing a blank trigger.
  const percents =
    percent === null || USAGE_LIMIT_WARNING_PERCENT_CHOICES.includes(percent)
      ? USAGE_LIMIT_WARNING_PERCENT_CHOICES
      : [percent, ...USAGE_LIMIT_WARNING_PERCENT_CHOICES]
  return (
    <>
      <SettingsRow
        label={title}
        description={
          percentSetting.setting.state === 'unsupported'
            ? getHostSettingUnsupportedNote(hostLabel, t)
            : description
        }
        labelId={percentLabelId}
        control={
          <Select
            value={percent === null ? '' : String(percent)}
            disabled={percent === null || !hostScope.available}
            onValueChange={(value) => void percentSetting.update(Number(value))}
          >
            <SelectTrigger size="sm" className="min-w-32" aria-labelledby={percentLabelId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {percents.map((choice) => (
                <SelectItem key={choice} value={String(choice)}>
                  {percentLabel(choice, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      {percent && action ? (
        <SettingsRow
          label={t('components.settings.nativeChat.usageLimitWarningActionTitle', 'Ask agents to')}
          description={actionCopy(action, t).description}
          labelId={actionLabelId}
          control={
            <Select
              value={action}
              disabled={!hostScope.available}
              onValueChange={(value) => {
                const picked = USAGE_LIMIT_WARNING_ACTIONS.find((choice) => choice === value)
                if (picked) {
                  void actionSetting.update(picked)
                }
              }}
            >
              <SelectTrigger size="sm" className="min-w-32" aria-labelledby={actionLabelId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {USAGE_LIMIT_WARNING_ACTIONS.map((choice) => (
                  <SelectItem key={choice} value={choice}>
                    {actionCopy(choice, t).label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      ) : null}
    </>
  )
}
