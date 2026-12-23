import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { openBotHome, openBotWorkspace, readBots } from '@/lib/bot-catalog'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { botConnectorRowKey, openBotConnectorPage } from './bot-connector-page'
import { botErrorMessage } from './bot-presentation'
import type { Bot } from '../../../../shared/bot-types'
import {
  type BotSettingsHost,
  type BotSettingsPage,
  type BotSettingsPlace as BotSettingsViewPlace,
  setBotSettingsPlace
} from './settings-view/bot-settings-place'

/** A subpage of the bot's settings, or Memory on its History; absent opens the root. */
export type BotSettingsPlace = BotSettingsPage | 'memory-history'

function viewPlace(botId: string, place: BotSettingsPlace | undefined): BotSettingsViewPlace {
  if (place === 'memory-history') {
    return { botId, page: 'memory', memoryTab: 'history' }
  }
  return { botId, page: place ?? null }
}

/** The bot in Settings › Bots, its view at `place`. */
export function openBotSettingsPage(botId: string, place?: BotSettingsPlace): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  setBotSettingsPlace('page', viewPlace(botId, place))
  openSettingsTarget({ pane: 'bots', repoId: null, sectionId: botId })
  openSettingsPage()
}

/** The bot's page with its panel's Activity tab showing its settings; false when its page can't open. */
function openBotSettingsPanel(bot: Bot, place: BotSettingsPlace | undefined): boolean {
  if (!openBotHome(bot)) {
    return false
  }
  setBotSettingsPlace('panel', viewPlace(bot.id, place))
  const { setRightSidebarTab, setRightSidebarOpen } = useAppStore.getState()
  setRightSidebarTab('bot-activity')
  setRightSidebarOpen(true)
  return true
}

/** The host a link opens the view in: Settings while Settings shows, else the bot's panel. */
function linkHost(): BotSettingsHost {
  return useAppStore.getState().activeView === 'settings' ? 'page' : 'panel'
}

/**
 * The bot's settings at `place`, in the host the link was clicked in: Settings › Bots from Settings,
 * else the bot's panel, which switches to the bot's page first. Settings when its page can't open.
 */
export function openBotSettings(botId: string, place?: BotSettingsPlace): void {
  const bot = readBots().find((entry) => entry.id === botId)
  if (
    linkHost() !== 'page' &&
    bot &&
    routeBotOpen(bot, place ? { kind: 'settings', place } : { kind: 'settings' })
  ) {
    return
  }
  if (linkHost() === 'page' || !bot || !openBotSettingsPanel(bot, place)) {
    openBotSettingsPage(botId, place)
  }
}

/** The bot's page with its Connectors tab showing; false when its page can't open. */
export function openBotConnectorsTab(bot: Bot, entryKey?: string): boolean {
  if (
    routeBotOpen(
      bot,
      entryKey && entryKey.length > 0 ? { kind: 'connectors', entryKey } : { kind: 'connectors' }
    )
  ) {
    return true
  }
  if (!openBotHome(bot)) {
    return false
  }
  openBotConnectorPage(entryKey === undefined ? null : botConnectorRowKey(bot, entryKey))
  const { setRightSidebarTab, setRightSidebarOpen } = useAppStore.getState()
  setRightSidebarTab('bot-connectors')
  setRightSidebarOpen(true)
  return true
}

/** Shows the open bot's panel at its Chats tab, and moves focus into it once mounted. */
export function revealBotChats(): void {
  const { setRightSidebarTab, setRightSidebarOpen } = useAppStore.getState()
  setRightSidebarTab('bot-chats')
  setRightSidebarOpen(true)
  let frames = 0
  const focusPanel = (): void => {
    const panel = document.querySelector<HTMLElement>('[data-bot-chats-panel]')
    if (panel) {
      panel.focus({ preventScroll: true })
    } else if (++frames < 30) {
      requestAnimationFrame(focusPanel)
    }
  }
  requestAnimationFrame(focusPanel)
}

/** The bot's page with its Chats tab showing, preserving its active chat tab; routes to the owning window if popped out. */
export function openBotChatsTab(bot: Bot, onOpened?: () => void): boolean {
  if (routeBotOpen(bot, { kind: 'chats' })) {
    return true
  }
  void openBotWorkspace(bot)
    .then((opened) => {
      if (opened) {
        onOpened?.()
        revealBotChats()
      }
    })
    .catch((error: unknown) => {
      toast.error(botErrorMessage(error))
    })
  return true
}
