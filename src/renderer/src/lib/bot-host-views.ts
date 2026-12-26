// Each bot host's state for views, apart from bot-catalog so a row reads it without loading the list.
import { useSyncExternalStore } from 'react'
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  readLiveBotHostIds,
  readBotHostState,
  subscribeToBotChanges,
  type BotHostState
} from './bot-catalog-snapshot'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

/** Why a listed host's bots can't be reached now: away, at its connection limit, or a shared agent's
 *  first link still being made; null while live, or for a host that lists no bots here. Every unreachable check reads this. */
export type BotHostDown = Exclude<BotHostState, 'live'> | null

export function readBotHostDown(hostId: ExecutionHostId): BotHostDown {
  const state = readBotHostState(hostId)
  return state === 'live' ? null : state
}

export function isBotHostDown(hostId: ExecutionHostId): boolean {
  return readBotHostDown(hostId) !== null
}

/** Whether the bot can take a task now: its host answers and it isn't paused. */
export function canTakeTask(bot: Bot): boolean {
  return !bot.paused && !isBotHostDown(bot.hostId)
}

/** Away or full: down, and no first link is being made. */
export function isBotHostAway(hostId: ExecutionHostId): boolean {
  const down = readBotHostDown(hostId)
  return down === 'offline' || down === 'full'
}

export function useBotHostDown(hostId: ExecutionHostId): BotHostDown {
  const read = (): BotHostDown => readBotHostDown(hostId)
  return useSyncExternalStore(subscribeToBotChanges, read, read)
}

/** Whether the host's bots show from its last read because it can't be reached now. */
export function useBotHostOffline(hostId: ExecutionHostId): boolean {
  return useBotHostDown(hostId) !== null
}

const NO_HOSTS: readonly ExecutionHostId[] = []
const readNoHosts = (): readonly ExecutionHostId[] => NO_HOSTS
/** A disconnected host keeps its last list. Watch membership without starting a listing. */
export function useListedBotHost(hostId: ExecutionHostId | null): boolean {
  const read = (): boolean => hostId !== null && readBotHostState(hostId) !== null
  return useSyncExternalStore(
    hostId === null ? subscribeToNothing : subscribeToBotChanges,
    read,
    read
  )
}

export function useLiveBotHostIds(enabled: boolean): readonly ExecutionHostId[] {
  const read = enabled ? readLiveBotHostIds : readNoHosts
  return useSyncExternalStore(enabled ? subscribeToBotChanges : subscribeToNothing, read, read)
}
