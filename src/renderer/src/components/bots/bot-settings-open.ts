import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { openBotHome, readBots, readHostBots } from '@/lib/bot-catalog'
import type { BotRef } from '@/lib/bot-hosts'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { botSettingsTargetId } from '../settings/bots/bot-settings-section-ids'
import { botConnectorRowKey, openBotConnectorPage } from './bot-connector-page'
import type { Bot } from '../../../../shared/bot-types'
import {
  type BotSettingsHost,
  type BotSettingsPage,
  type BotSettingsPlace as BotSettingsViewPlace,
  setBotSettingsPlace
} from './settings-view/bot-settings-place'

/** A subpage of the bot's settings, or Memory on its History; absent opens the root. */
export type BotSettingsPlace = BotSettingsPage | 'memory-history'

function listedBot(target: BotRef | string): Bot | undefined {
  return typeof target === 'string'
    ? readBots().find((entry) => entry.id === target)
    : readHostBots(target.hostId).find((entry) => entry.id === target.id)
}

function viewPlace(
  target: BotRef | string,
  place: BotSettingsPlace | undefined
): BotSettingsViewPlace {
  const identity =
    typeof target === 'string' ? { botId: target } : { botId: target.id, hostId: target.hostId }
  if (place === 'memory-history') {
    return { ...identity, page: 'memory', memoryTab: 'history' }
  }
  return { ...identity, page: place ?? null }
}

/** The bot in Settings › Bots, its view at `place`. */
export function openBotSettingsPage(target: BotRef | string, place?: BotSettingsPlace): void {
  const ref = typeof target === 'string' ? (listedBot(target) ?? target) : target
  const sectionId = typeof ref === 'string' ? ref : botSettingsTargetId(ref)
  setBotSettingsPlace('page', viewPlace(ref, place))
  appStoreActions.openSettingsTarget({ pane: 'bots', repoId: null, sectionId })
  appStoreActions.openSettingsPage()
}

/** The bot's page with its panel's Activity tab showing its settings; false when its page can't open. */
function openBotSettingsPanel(bot: Bot, place: BotSettingsPlace | undefined): boolean {
  if (!openBotHome(bot)) {
    return false
  }
  setBotSettingsPlace('panel', viewPlace(bot, place))
  appStoreActions.setRightSidebarTab('bot-activity')
  appStoreActions.setRightSidebarOpen(true)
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
  const bot = listedBot(target)
  if (
    linkHost() !== 'page' &&
    bot &&
    routeBotOpen(bot, place ? { kind: 'settings', place } : { kind: 'settings' })
  ) {
    return
  }
  if (linkHost() === 'page' || !bot || !openBotSettingsPanel(bot, place)) {
    openBotSettingsPage(bot ?? target, place)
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
  appStoreActions.setRightSidebarTab('bot-connectors')
  appStoreActions.setRightSidebarOpen(true)
  return true
}
