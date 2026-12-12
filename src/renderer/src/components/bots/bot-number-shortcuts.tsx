import { useLayoutEffect } from 'react'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { useBotSidebarModel } from './use-bot-sidebar-model'
import { openBotFromSidebar } from './BotRow'

let visibleBots: readonly Bot[] = []
let searchBots: readonly Bot[] | null = null
let onOpenBot = (): void => {}

export function setBotSearchShortcutTargets(bots: readonly Bot[] | null): void {
  searchBots = bots
}

export function useBotShortcutTargets(bots: readonly Bot[], onOpen: () => void): void {
  useLayoutEffect(() => {
    visibleBots = bots
    onOpenBot = onOpen
    return () => {
      visibleBots = []
    }
  }, [bots, onOpen])
}

const noop = (): void => {}

export function BotShortcutModel(): null {
  const { entries } = useBotSidebarModel()
  const collapsed = useAppStore((s) => s.collapsedGroups.has(BOTS_GROUP_KEY))
  const bots = entries.flatMap((entry) => (!collapsed && entry.kind === 'bot' ? [entry.bot] : []))
  useBotShortcutTargets(bots, noop)
  return null
}

export function activateBotNumberShortcut(index: number): void {
  const bot = (searchBots ?? visibleBots)[index]
  if (bot) {
    openBotFromSidebar(bot, onOpenBot)
  }
}
