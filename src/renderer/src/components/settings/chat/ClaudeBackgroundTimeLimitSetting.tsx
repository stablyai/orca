import type React from 'react'
import { useId } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  CLAUDE_BACKGROUND_TIME_LIMIT_KEEP,
  CLAUDE_BACKGROUND_TIME_LIMIT_MAX_MINUTES,
  CLAUDE_BACKGROUND_TIME_LIMIT_MINUTE_CHOICES
} from '#shared/native-chat/settings/native-chat-claude-background-time-limit'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatMinutesDuration } from '@/i18n/ui-intl-formatters'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { appStoreActions } from '@/store/actions'

function formatBackgroundTimeLimitMinutes(
  minutes: number,
  t: Translate = translate,
  intlLocale?: string
): string {
  if (minutes === CLAUDE_BACKGROUND_TIME_LIMIT_KEEP) {
    return t(
      'components.settings.nativeChat.claudeBackgroundTimeLimitKeep',
      '30 minutes (Claude Code default)'
    )
  }
  return formatMinutesDuration(minutes, intlLocale)
}

type ClaudeBackgroundTimeLimitSettingProps = {
  settings: GlobalSettings
  /** The host that starts its Claude chats' agents. */
  hostScope: SettingsHostScope
  title: string
  description: string
}

/** Background commands outlive the 30-minute default only when the user picks a longer limit. */
export function ClaudeBackgroundTimeLimitSetting({
  settings,
  hostScope,
  title,
  description
}: ClaudeBackgroundTimeLimitSettingProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const labelId = useId()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'nativeChatClaudeBackgroundTimeLimitMinutes',
    localSettings: settings,
    // The throwing variant, so a failed local save shows the toast instead of only logging.
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  // A hand-edited value past the ceiling shows the limit Claude Code will actually get.
  const minutes =
    setting.state === 'ready'
      ? Math.min(setting.value, CLAUDE_BACKGROUND_TIME_LIMIT_MAX_MINUTES)
      : null
  // Keep a hand-edited value selectable rather than showing a blank trigger.
  const options =
    minutes === null || CLAUDE_BACKGROUND_TIME_LIMIT_MINUTE_CHOICES.includes(minutes)
      ? CLAUDE_BACKGROUND_TIME_LIMIT_MINUTE_CHOICES
      : [minutes, ...CLAUDE_BACKGROUND_TIME_LIMIT_MINUTE_CHOICES]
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
          <SelectTrigger size="sm" className="min-w-48" aria-labelledby={labelId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((choice) => (
              <SelectItem key={choice} value={String(choice)}>
                {formatBackgroundTimeLimitMinutes(choice, t, intlLocale)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
