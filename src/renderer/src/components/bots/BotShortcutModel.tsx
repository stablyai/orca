import { useLayoutEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { useBotSidebarModel } from './use-bot-sidebar-model'
import { setBotNumberShortcutTarget } from './bot-number-shortcuts'
import { openBotFromNumberShortcut } from './sidebar/rows/BotRow'
import type { BotSearchEntry } from './sidebar/rows/BotSearchResultRow'

export function useBotSearchShortcutTargets(
  hasQuery: boolean,
  matches: readonly { entry: BotSearchEntry }[],
  onSelect: (entry: BotSearchEntry, target: 'home') => void
): void {
  useLayoutEffect(() => {
    if (!hasQuery) {
      return
    }
    const bots = matches.flatMap(({ entry }) => (entry.kind === 'bot' ? [entry] : []))
    return setBotNumberShortcutTarget('search', (index) => {
      const entry = bots[index]
      if (entry) {
        onSelect(entry, 'home')
      }
    })
  }, [hasQuery, matches, onSelect])
}

export function useBotShortcutTargets(
  entries: ReturnType<typeof useBotSidebarModel>['list']['entries'],
  collapsed: boolean,
  onOpenBot: () => void
): void {
  useLayoutEffect(() => {
    if (collapsed) {
      return
    }
    const bots = entries.flatMap((entry) => (entry.kind === 'bot' ? [entry.bot] : []))
    return setBotNumberShortcutTarget('list', (index) => {
      const bot = bots[index]
      if (bot) {
        openBotFromNumberShortcut(bot, onOpenBot)
      }
    })
  }, [entries, collapsed, onOpenBot])
}

export function BotShortcutModel({
  onOpenBot,
  windowScoped = false,
  standalone = false,
  tabScoped = false,
  scopedClaims
}: {
  onOpenBot: () => void
  windowScoped?: boolean
  standalone?: boolean
  tabScoped?: boolean
  scopedClaims?: readonly BotWindowClaim[]
}): null {
  const { list } = useBotSidebarModel(windowScoped, tabScoped, scopedClaims)
  const collapsed = useAppStoreKey(
    'collapsedGroups',
    (s) => !(standalone && !windowScoped) && !tabScoped && s.has(BOTS_GROUP_KEY)
  )
  useBotShortcutTargets(list.entries, collapsed, onOpenBot)
  return null
}
