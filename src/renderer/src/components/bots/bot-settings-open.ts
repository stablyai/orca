import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { openBotHome, readBots, readHostBots } from '@/lib/bot-catalog'
import {
  isBotHostListingHydrated,
  readBotHostIds,
  readBotHostListed,
  readUpdateNeededBotHosts
} from '@/lib/bot-catalog-snapshot'
import type { BotRef } from '@/lib/bot-hosts'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { botSettingsTargetId } from '../settings/bots/bot-settings-section-ids'
import { botConnectorRowKey, openBotConnectorPage } from './bot-connector-page'
import type { Bot } from '../../../../shared/bot-types'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  type BotSettingsHost,
  type BotSettingsPage,
  type BotSettingsPlace as BotSettingsViewPlace,
  setBotSettingsPlace
} from './settings-view/bot-settings-place'

/** A subpage of the bot's settings, or Memory on its History; absent opens the root. */
export type BotSettingsPlace = BotSettingsPage | 'memory-history'

/** For a link with no computer, null means ambiguous and undefined waits for the catalog. */
export function botForSettingsLink(id: string): Bot | null | undefined {
  const matches = readBots().filter((entry) => entry.id === id)
  if (matches.length > 1) {
    return null
  }
  const hosts = readBotHostIds()
  if (!isBotHostListingHydrated() || !hosts.every(readBotHostListed)) {
    return undefined
  }
  // A new pairing appears in the environment catalog before its first capability report.
  const known = new Set([...hosts, ...readUpdateNeededBotHosts()])
  if (
    useAppStore
      .getState()
      .runtimeEnvironments.some((env) => !known.has(toRuntimeExecutionHostId(env.id)))
  ) {
    return undefined
  }
  return matches[0]
}

function viewPlace(
  target: BotRef | string,
  place: BotSettingsPlace | undefined
): BotSettingsViewPlace {
  const identity =
    typeof target === 'string'
      ? { botId: target, pendingHost: true }
      : { botId: target.id, hostId: target.hostId }
  if (place === 'memory-history') {
    return { ...identity, page: 'memory', memoryTab: 'history' }
  }
  return { ...identity, page: place ?? null }
}

/** The bot in Settings › Bots, its view at `place`. */
export function openBotSettingsPage(target: BotRef | string, place?: BotSettingsPlace): void {
  const ref = typeof target === 'string' ? botForSettingsLink(target) : target
  const sectionId = ref ? botSettingsTargetId(ref) : undefined
  setBotSettingsPlace('page', ref === null ? null : viewPlace(ref ?? target, place))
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
  const bot =
    typeof target === 'string'
      ? botForSettingsLink(target)
      : readHostBots(target.hostId).find((entry) => entry.id === target.id)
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
