// A bot's Composio apps as its cards, Add connector and Tools read them: the key's state and the bot's
// sign-ins, read once per bot however many show them, and again on the host's bots-changed notice.
import { useEffect, useSyncExternalStore } from 'react'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  ComposioConnections,
  ComposioStatus
} from '../../../../../shared/composio/composio-apps'
import { botToolErrorMessage } from '../bot-tools-client'

export type ComposioBotView = {
  status: ComposioStatus | null
  /**
   * Null until first read and while no key is saved. A refused key or a failed read keeps the last
   * sign-ins read, so the bot's apps stay listed while the owner fixes it.
   */
  connections: ComposioConnections | null
  /** Composio's own words when the sign-ins couldn't be read. */
  error: string | null
}

const EMPTY: ComposioBotView = { status: null, connections: null, error: null }

type Entry = { bot: BotRef; view: ComposioBotView; readers: number; reading: number }
// By botRefKey.
const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
let attached = 0
let stopListening: (() => void) | null = null

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

async function read(ref: BotRef): Promise<void> {
  const key = botRefKey(ref)
  const entry = entries.get(key)
  if (!entry) {
    return
  }
  const { bot } = entry
  const ticket = (entry.reading += 1)
  const status = await callBotRpc<ComposioStatus>(bot, 'bots.composio.status', {
    botId: bot.id
  }).catch(() => null)
  const known = entry.view.connections
  let connections: ComposioConnections | null = status?.key === 'none' ? null : known
  let error: string | null = null
  if (status?.key === 'ok') {
    connections = await callBotRpc<ComposioConnections>(bot, 'bots.composio.connections', {
      botId: bot.id
    }).catch((failure: unknown) => {
      error = botToolErrorMessage(failure)
      return known
    })
  }
  // A later read started while this one was out; it wins.
  if (entries.get(key) !== entry || entry.reading !== ticket) {
    return
  }
  entry.view = { status, connections, error }
  emit()
}

/** Re-reads the shown bots of one host, or of every host. */
export function rereadAllComposioBots(hostId?: ExecutionHostId): void {
  for (const entry of entries.values()) {
    if (entry.readers > 0 && (hostId === undefined || entry.bot.hostId === hostId)) {
      void read(entry.bot)
    }
  }
}

function attach(bot: BotRef): () => void {
  const key = botRefKey(bot)
  let entry = entries.get(key)
  if (!entry) {
    entry = { bot: { hostId: bot.hostId, id: bot.id }, view: EMPTY, readers: 0, reading: 0 }
    entries.set(key, entry)
  }
  entry.readers += 1
  if (entry.readers === 1) {
    void read(bot)
  }
  if (attached === 0) {
    stopListening = onBotsChanged(rereadAllComposioBots, undefined, { kinds: ['settings', 'bot'] })
  }
  attached += 1
  return () => {
    const current = entries.get(key)
    if (current) {
      current.readers -= 1
    }
    attached -= 1
    if (attached === 0) {
      stopListening?.()
      stopListening = null
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const readComposioBot = (bot: BotRef) => entries.get(botRefKey(bot))?.view ?? EMPTY

/** Null reads nothing, for a surface that shows a bot only sometimes. */
export function useComposioBot(bot: BotRef | null): ComposioBotView {
  const hostId = bot?.hostId ?? null
  const botId = bot?.id ?? null
  const key = bot ? botRefKey(bot) : null
  useEffect(() => (hostId && botId ? attach({ hostId, id: botId }) : undefined), [hostId, botId])
  return useSyncExternalStore(subscribe, () => (key ? entries.get(key)?.view : null) ?? EMPTY)
}

/** Reads one bot's Composio again, for a row's Check again. */
export function rereadComposioBot(bot: BotRef): void {
  void read(bot)
}

/** For tests: forget every read. */
export function resetComposioClientForTest(): void {
  entries.clear()
  attached = 0
  stopListening?.()
  stopListening = null
}
