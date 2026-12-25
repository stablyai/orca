import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotRequestCardReading } from '../../../../../shared/bots/requests/bot-request-card'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  PairedServerAskList,
  type PairedServerAskCard
} from '../../../../../shared/rpc-contract/paired-server-asks-params'
import { botHostTarget, callBotRpc } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { createBotHostRead, useBotHostRead } from './use-bot-host-read'
import { isPairedServerAskHeld } from './paired-server-held-asks'
import { readsPairedServerAsks } from './paired-server-read-hosts'

const NO_CARDS: readonly PairedServerAskCard[] = []

// An older host has no such cards to show.
const isMethodNotFound = (error: unknown): boolean =>
  error instanceof RuntimeRpcCallError && error.code === 'method_not_found'

// A card comes and goes with a `chats` notice for its bot.
const botCardsRead = createBotHostRead<readonly PairedServerAskCard[]>(
  'pairedServerAsks.list',
  (result: never) => result,
  'Failed to read messages waiting from paired servers:',
  ['chats'],
  0,
  false,
  {
    partsOf: () => null,
    maxParts: 0,
    load: async (bot) => {
      if (!readsPairedServerAsks(bot.hostId)) {
        return NO_CARDS
      }
      try {
        const read = await callBotRpc(bot, 'pairedServerAsks.list', { botId: bot.id })
        return PairedServerAskList.parse(read).cards
      } catch (error) {
        if (isMethodNotFound(error)) {
          return NO_CARDS
        }
        throw error
      }
    }
  }
)

/** Agents on paired servers waiting for a person to let them message `bot`, read from its host. */
export function usePairedServerAsks(bot: Bot | null): readonly PairedServerAskCard[] {
  return useBotHostRead(botCardsRead, bot) ?? NO_CARDS
}

// Every prompt an agent host holds, for the server chats whose asks wait behind them, read per host.
type HostCards = {
  cards: readonly PairedServerAskCard[]
  loaded: boolean
  reading: Promise<void> | null
  again: boolean
  listeners: Set<() => void>
  stopNotices: (() => void) | null
}

const hostCards = new Map<ExecutionHostId, HostCards>()
const NO_HOST_IDS: readonly ExecutionHostId[] = []
const NO_HOST_CARDS: ReadonlyMap<ExecutionHostId, readonly PairedServerAskCard[]> = new Map()
const hostIdsByKey = new Map<string, readonly ExecutionHostId[]>()
let hostCardsSnapshot: ReadonlyMap<ExecutionHostId, readonly PairedServerAskCard[]> = NO_HOST_CARDS

function publishHostCards(): void {
  hostCardsSnapshot = new Map([...hostCards].map(([id, entry]) => [id, entry.cards]))
}

function stableHostList(hostIds: readonly ExecutionHostId[]): readonly ExecutionHostId[] {
  if (hostIds.length === 0) {
    return NO_HOST_IDS
  }
  const key = hostIds.join('\u0000')
  let cached = hostIdsByKey.get(key)
  if (!cached) {
    if (hostIdsByKey.size > 64) {
      hostIdsByKey.clear()
    }
    cached = [...hostIds]
    hostIdsByKey.set(key, cached)
  }
  return cached
}

const readHostCardsSnapshot = (): ReadonlyMap<ExecutionHostId, readonly PairedServerAskCard[]> =>
  hostCardsSnapshot
const readNoHostCards = (): ReadonlyMap<ExecutionHostId, readonly PairedServerAskCard[]> =>
  NO_HOST_CARDS
const subscribeToNothing = (): (() => void) => () => {}

function hostCardsOf(hostId: ExecutionHostId): HostCards {
  let entry = hostCards.get(hostId)
  if (!entry) {
    entry = {
      cards: NO_CARDS,
      loaded: false,
      reading: null,
      again: false,
      listeners: new Set(),
      stopNotices: null
    }
    hostCards.set(hostId, entry)
  }
  return entry
}

function readHostCards(hostId: ExecutionHostId): void {
  if (!readsPairedServerAsks(hostId)) {
    return
  }
  const entry = hostCardsOf(hostId)
  if (entry.reading) {
    entry.again = true
    return
  }
  entry.reading = callRuntimeRpc(botHostTarget(hostId), 'pairedServerAsks.list', {})
    .then((read) => {
      entry.cards = PairedServerAskList.parse(read).cards
      entry.loaded = true
      publishHostCards()
      entry.listeners.forEach((listener) => listener())
    })
    .catch((error: unknown) => {
      if (!isMethodNotFound(error)) {
        console.error('Failed to read messages waiting from paired servers:', error)
      }
    })
    .finally(() => {
      entry.reading = null
      if (entry.again) {
        entry.again = false
        readHostCards(hostId)
      }
    })
}

function subscribeHostCards(hostId: ExecutionHostId, listener: () => void): () => void {
  const entry = hostCardsOf(hostId)
  entry.listeners.add(listener)
  if (!entry.stopNotices) {
    entry.stopNotices = onBotsChanged(() => readHostCards(hostId), hostId, { kinds: ['chats'] })
    readHostCards(hostId)
  }
  return () => {
    entry.listeners.delete(listener)
    if (entry.listeners.size === 0) {
      entry.stopNotices?.()
      entry.stopNotices = null
    }
  }
}

const confirmedDeliveredAsks = new Set<string>()

export type HeldPairedServerAskState = 'unknown' | 'held' | 'delivered'

/** Whether agent host `hostId` holds `messageId` behind a server's prompt, has confirmed
 *  delivering it into its bot mailbox, or hasn't confirmed either yet; null reads nothing. */
export function useHeldPairedServerAskState(
  messageId: string | undefined,
  hostId: ExecutionHostId | null
): HeldPairedServerAskState {
  const subscribeHost = useCallback(
    (listener: () => void) => (hostId ? subscribeHostCards(hostId, listener) : () => {}),
    [hostId]
  )
  const readHeld = useCallback((): 'unknown' | 'held' | 'not-held' => {
    if (!hostId || messageId === undefined) {
      return 'unknown'
    }
    const entry = hostCardsOf(hostId)
    if (!entry.loaded) {
      return 'unknown'
    }
    return isPairedServerAskHeld(entry.cards, messageId) ? 'held' : 'not-held'
  }, [hostId, messageId])
  const heldState = useSyncExternalStore(subscribeHost, readHeld, readHeld)
  const key = hostId && messageId ? `${hostId}\u0000${messageId}` : null
  const [deliveredKey, setDeliveredKey] = useState<string | null>(() =>
    key && confirmedDeliveredAsks.has(key) ? key : null
  )
  const confirmed = key !== null && (deliveredKey === key || confirmedDeliveredAsks.has(key))
  useEffect(() => {
    if (!hostId || !messageId || !key || heldState !== 'not-held' || confirmed) {
      return
    }
    if (!readsPairedServerAsks(hostId)) {
      return
    }
    let live = true
    const check = () =>
      void callRuntimeRpc<BotRequestCardReading>(botHostTarget(hostId), 'bots.request.outcome', {
        messageId
      })
        .then((result) => {
          if (!live || result.delivered !== true) {
            return
          }
          if (confirmedDeliveredAsks.size > 512) {
            confirmedDeliveredAsks.clear()
          }
          confirmedDeliveredAsks.add(key)
          setDeliveredKey(key)
        })
        .catch(() => {})
    check()
    const stop = onBotsChanged(check, hostId, { kinds: ['chats'] })
    return () => {
      live = false
      stop()
    }
  }, [hostId, messageId, key, heldState, confirmed])
  if (heldState === 'held') {
    return 'held'
  }
  return heldState === 'not-held' && confirmed ? 'delivered' : 'unknown'
}

/** Held prompts across a chat's receiving agent hosts; subscribes to nothing when empty. */
export function usePairedServerCardsForHosts(
  hostIds: readonly ExecutionHostId[]
): ReadonlyMap<ExecutionHostId, readonly PairedServerAskCard[]> {
  const stableHostIds = stableHostList(hostIds)
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = stableHostIds.map((hostId) => subscribeHostCards(hostId, listener))
      return () => {
        stops.forEach((stop) => stop())
      }
    },
    [stableHostIds]
  )
  const active = stableHostIds.length > 0
  return useSyncExternalStore(
    active ? subscribe : subscribeToNothing,
    active ? readHostCardsSnapshot : readNoHostCards,
    active ? readHostCardsSnapshot : readNoHostCards
  )
}

export const readPairedServerAsks = (key: string) => botCardsRead.snapshot(key) ?? NO_CARDS
