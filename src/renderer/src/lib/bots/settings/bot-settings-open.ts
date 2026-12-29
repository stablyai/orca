import { isSameBot, type BotRef } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { openBotHome, readBots } from '@/lib/bot-catalog'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { botConnectorRowKey, openBotConnectorPage } from '@/lib/bots/settings/bot-connector-page'
import { botWorkChoicesRowId } from '@/lib/bots/settings/bot-work-choices-row-id'
import type { BotWorkTopic } from '#shared/bots/settings/bot-work-intro'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { BotOpenTarget } from '#shared/window-ownership/bot-open-request'
import type { Bot } from '../../../../../shared/bot-types'
import {
  type BotSettingsHost,
  type BotSettingsPage,
  type BotSettingsPlace as BotSettingsViewPlace,
  botSettingsKey,
  leaveBotSettingsPanelThen,
  readBotSettingsPlace,
  setBotSettingsPlace
} from '@/lib/bots/settings/bot-settings-place'

/** A subpage of the bot's settings, Memory on its History, or a row to light on the root; absent opens the root. */
export type BotSettingsPlace = BotSettingsPage | 'memory-history' | BotWorkTopic

function viewPlace(botKey: string, place: BotSettingsPlace | undefined): BotSettingsViewPlace {
  if (place === 'memory-history') {
    return { botKey, page: 'memory', memoryTab: 'history' }
  }
  if (place === 'codeWork' || place === 'questions') {
    return { botKey, page: null, lit: place }
  }
  return { botKey, page: place ?? null }
}

/**
 * The listed bot `target` names. A bare id, as a chat row has, means the bot on the active
 * workspace's computer when two computers list it.
 */
export function findSettingsBot(target: BotRef | string): Bot | undefined {
  if (typeof target !== 'string') {
    return readBots().find((bot) => isSameBot(bot, target))
  }
  const matches = readBots().filter((bot) => bot.id === target)
  const activeHostId = useAppStore.getState().activeWorkspaceExecutionHostId
  return matches.find((bot) => bot.hostId === activeHostId) ?? matches[0]
}

/** The bot in Settings › Bots, its view at `place`. */
export function openBotSettingsPage(botKey: string, place?: BotSettingsPlace): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  setBotSettingsPlace('page', viewPlace(botKey, place))
  openSettingsTarget({ pane: 'bots', repoId: null, sectionId: botKey })
  openSettingsPage()
}

/** Settings › Bots at the rows on how a computer's bots work: both, or the one `topic` names.
 *  False when the person stays on the bot page. */
export function openBotWorkSettings(
  hostId: ExecutionHostId,
  topic?: BotWorkTopic
): Promise<boolean> {
  // Settings covers the panel, which drops its open page.
  return leaveBotSettingsPanelThen(() => {
    const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
    openSettingsTarget({
      pane: 'bots',
      repoId: null,
      sectionId: botWorkChoicesRowId(hostId, topic)
    })
    openSettingsPage()
  })
}

/** The bot's page with its panel's Activity tab showing its settings; false when its page can't open. */
function openBotSettingsPanel(bot: Bot, place: BotSettingsPlace | undefined): boolean {
  if (!openBotHome(bot)) {
    return false
  }
  const next = viewPlace(botSettingsKey(bot), place)
  const show = (): void => setBotSettingsPlace('panel', next)
  const shown = readBotSettingsPlace('panel')
  if (shown?.botKey === next.botKey && shown.page !== next.page) {
    void leaveBotSettingsPanelThen(show)
  } else {
    show()
  }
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
export function openBotSettings(target: BotRef | string, place?: BotSettingsPlace): void {
  const bot = findSettingsBot(target)
  if (
    bot &&
    routeBotSettingsOpen(bot, place ? { kind: 'settings', place } : { kind: 'settings' })
  ) {
    return
  }
  if (linkHost() === 'page' || !bot || !openBotSettingsPanel(bot, place)) {
    openBotSettingsPage(
      bot ? botSettingsKey(bot) : typeof target === 'string' ? target : botSettingsKey(target),
      place
    )
  }
}

export function routeBotSettingsOpen(bot: Bot, target: BotOpenTarget): boolean {
  return linkHost() !== 'page' && routeBotOpen(bot, target)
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
