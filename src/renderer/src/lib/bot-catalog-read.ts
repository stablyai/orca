import { useSyncExternalStore } from 'react'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { BotRef } from './bot-hosts'
import type { Bot } from '../../../shared/bot-types'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectBotsEnabled } from './bots-enabled'
import {
  readBots,
  readHostBots,
  readBotItemsNeedingOwner,
  readBotHostConnectorStatus,
  type BotHostConnectorStatus,
  readHasBot,
  readHasSyncedBot,
  subscribeToBotChanges
} from './bot-catalog-snapshot'
import { followBotHostNotices, refreshBots } from './bot-host-refresh'

export { readBots, readHostBots, subscribeToBotChanges }

export function useBotsEnabled(): boolean {
  return useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsEnabled)
}

export function readBotsEnabled(): boolean {
  return selectBotsEnabled(useAppStore.getState())
}

const NO_BOTS: readonly Bot[] = []

let loaded = false

function subscribe(listener: () => void): () => void {
  const unsubscribe = subscribeToBotChanges(listener)
  if (!loaded) {
    loaded = true
    // For the session: each host's change, or its coming back, re-reads only that host.
    followBotHostNotices()
    void refreshBots()
  }
  return unsubscribe
}
export { subscribe as subscribeToBotCatalog }

const subscribeToNothing = (): (() => void) => () => {}
const readNoBots = (): readonly Bot[] => NO_BOTS

/** Every listed host's bots; `enabled: false` reads nothing, for shared surfaces that only need bots on a bot's page. */
export function useBots(enabled = true): readonly Bot[] {
  const read = enabled ? readBots : readNoBots
  return useSyncExternalStore(enabled ? subscribe : subscribeToNothing, read, read)
}

const readHasAnyBot = (): boolean => readBots().length > 0
const readFalse = (): boolean => false

/** Whether any listed bot is synced to Slack, GitHub or Discord. Passive: follows bots another
 *  surface listed and starts no listing itself; reads nothing while disabled. */
export function useHasSyncedConnectorBot(enabled: boolean): boolean {
  const read = enabled ? readHasSyncedBot : readFalse
  return useSyncExternalStore(enabled ? subscribeToBotChanges : subscribeToNothing, read, read)
}

/** Whether any bot is listed. Passive: starts no listing itself; reads nothing while disabled. */
export function useHasListedBot(enabled: boolean): boolean {
  const read = enabled ? readHasAnyBot : readFalse
  return useSyncExternalStore(enabled ? subscribeToBotChanges : subscribeToNothing, read, read)
}

const readNoBot = (): null => null

/** `readHasBot`, or null while `enabled` is false. */
export function useHasBot(enabled: boolean): boolean | null {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeToNothing,
    enabled ? readHasBot : readNoBot,
    enabled ? readHasBot : readNoBot
  )
}

/** One host's bots, for what belongs to that computer, such as its own accounts in Settings › Bots;
 *  `enabled: false` reads nothing and starts no listing. */
export function useHostBots(hostId: ExecutionHostId, enabled = true): readonly Bot[] {
  const read = enabled ? (): readonly Bot[] => readHostBots(hostId) : readNoBots
  return useSyncExternalStore(enabled ? subscribe : subscribeToNothing, read, read)
}

export const useCatalogRead = <T>(read: () => T): T => useSyncExternalStore(subscribe, read, read)

/** The bot's Needs you items that aren't stale, from its host's last list read or items notice; null
 *  until one lands, or with no bot. */
export function useListedBotItemsNeedingOwner(bot: BotRef | null): number | null {
  return useCatalogRead((): number | null => (bot ? readBotItemsNeedingOwner(bot) : null))
}

/** The host's link to Orca Cloud, from its last bots.list; undefined from an older host or without Orca Cloud. */
export function useBotHostConnectorStatus(
  hostId: ExecutionHostId
): BotHostConnectorStatus | undefined {
  return useCatalogRead((): BotHostConnectorStatus | undefined =>
    readBotHostConnectorStatus(hostId)
  )
}
