import { useCallback, useSyncExternalStore } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  PairedServerAskList,
  type PairedServerAskCard
} from '../../../../shared/rpc-contract/paired-server-asks-params'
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
  reading: Promise<void> | null
  again: boolean
  listeners: Set<() => void>
  stopNotices: (() => void) | null
}

const hostCards = new Map<ExecutionHostId, HostCards>()

function hostCardsOf(hostId: ExecutionHostId): HostCards {
  let entry = hostCards.get(hostId)
  if (!entry) {
    entry = {
      cards: NO_CARDS,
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

/** Whether agent host `hostId` still holds an ask behind a server's prompt (it leaves once let in or
 *  declined); null reads nothing. */
export function useHeldPairedServerAsk(
  messageId: string | undefined,
  hostId: ExecutionHostId | null
): boolean {
  const subscribeHost = useCallback(
    (listener: () => void) => (hostId ? subscribeHostCards(hostId, listener) : () => {}),
    [hostId]
  )
  const readHost = useCallback(
    (): readonly PairedServerAskCard[] => (hostId ? hostCardsOf(hostId).cards : NO_CARDS),
    [hostId]
  )
  const cards = useSyncExternalStore(subscribeHost, readHost, readHost)
  return messageId !== undefined && isPairedServerAskHeld(cards, messageId)
}
