import { PermissionDefaultBadge } from '@/components/agent/launch-settings/AgentPermissionChoiceItems'
import type { Translate } from '@/i18n/use-translate'
import type { BotLookAround } from '../../../../../shared/bots/look-around/bot-look-around'
import { lookAroundValue } from './bot-settings-row-states'

/** "4h", badged Default while the bot follows its host's default, as Permissions is. */
export function lookAroundRowValue(setting: BotLookAround, t: Translate): React.ReactNode {
  const value = lookAroundValue(setting)
  if (!setting.followsDefault) {
    return value
  }
  return (
    <span className="inline-flex items-center gap-1.5 align-top">
      <PermissionDefaultBadge
        label={t('settings.bots.lookAround.defaultBadge', 'Default')}
        size="sm"
      />
      <span className="sr-only"> </span>
      {value}
    </span>
  )
}
