import { botRefKey } from '@/lib/bot-hosts'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { BotGroupItemsScope } from '../../../../../shared/bots/groups/bot-group-items-scope'

/** The group's Items scope: its own work until Everywhere is picked, then as last picked. */
export function useBotGroupItemsScope(
  group: BotGroup
): [BotGroupItemsScope, (scope: BotGroupItemsScope) => void] {
  const key = botRefKey(group)
  const everywhere = useAppStoreKey('botGroupItemsEverywhere', (keys) => keys.includes(key))
  return [
    everywhere ? 'all' : 'group',
    (scope) => appStoreActions.setBotGroupItemsScope(key, scope)
  ]
}
