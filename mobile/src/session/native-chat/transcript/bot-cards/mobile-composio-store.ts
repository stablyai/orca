// A bot's Composio as its chat's setup cards read it, like the computer's composio-client: the key's state
// and the bot's sign-ins, one read per bot however many cards show, again on the host's notices, a
// reconnect or the foreground (so a sign-in finished in the browser shows on return).
import { useEffect, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { startHostBotRefresh } from '../../../../bots/core/host-bot-refresh'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { composioConnectionsRead, composioStatusRead } from './mobile-composio-operations'
import { createListenerSet } from '../../../../../../src/shared/collections/listener-set'

export type MobileComposio = {
  status: { key: string; added: boolean } | null
  /** Null until read and while no key is saved; a failed read keeps the last. */
  connections: {
    connections: {
      app: string
      name?: string
      status: string
      label: string | null
      id?: string
    }[]
    pending: { app: string; url: string }[]
  } | null
  /** The last read of the sign-ins failed. */
  unread: boolean
}

const EMPTY: MobileComposio = { status: null, connections: null, unread: false }

type Entry = {
  /** Held only while a card shows, so a closed or replaced client isn't kept for the app's life. */
  client: RpcClient | null
  botId: string
  view: MobileComposio
  readers: number
  stop: (() => void) | null
  /** The host answered a status read once; until then the refresh keeps polling. */
  replied: boolean
  /** One read at a time; a refresh asked for meanwhile runs once after it, so a slow host still lands. */
  reading: boolean
  again: boolean
}

// By `hostKey` and bot id.
const entries = new Map<string, Entry>()
const listeners = createListenerSet()

const keyOf = (hostKey: string, botId: string): string => `${hostKey}\u0000${botId}`

async function readOnce(entry: Entry, client: RpcClient): Promise<MobileComposio | null> {
  const { botId } = entry
  const status = await composioStatusRead
    .request(client, { botId })
    .then((response) => composioStatusRead.interpret(response))
    .catch(() => null)
  // Unread, the card keeps what it last read and the refresh asks again.
  if (!status) {
    return null
  }
  let connections = status.key === 'none' ? null : entry.view.connections
  let unread = false
  if (status.key === 'ok') {
    connections = await composioConnectionsRead
      .request(client, { botId })
      .then((response) => composioConnectionsRead.interpret(response))
      .catch(() => {
        unread = true
        return entry.view.connections
      })
  }
  return { status, connections, unread }
}

async function read(key: string): Promise<void> {
  const entry = entries.get(key)
  if (!entry?.client) {
    return
  }
  if (entry.reading) {
    entry.again = true
    return
  }
  entry.reading = true
  try {
    do {
      entry.again = false
      const client: RpcClient | null = entry.client
      if (!client) {
        return
      }
      const view = await readOnce(entry, client)
      if (entries.get(key) !== entry) {
        return
      }
      // A reply read through a client the cards no longer hold is dropped.
      if (view && entry.client === client) {
        entry.replied = true
        entry.view = view
        listeners.notify()
      }
    } while (entry.again)
  } finally {
    entry.reading = false
  }
}

function attach(key: string, client: RpcClient, botId: string): () => void {
  let entry = entries.get(key)
  if (entry?.client && entry.client !== client) {
    entry.stop?.()
    entries.delete(key)
    entry = undefined
  }
  if (!entry) {
    entry = {
      client,
      botId,
      view: EMPTY,
      readers: 0,
      stop: null,
      replied: false,
      reading: false,
      again: false
    }
    entries.set(key, entry)
  }
  const attached = entry
  attached.client = client
  attached.readers += 1
  // The refresh reads once as it starts.
  if (!attached.stop) {
    attached.stop = startHostBotRefresh({
      client,
      appState: AppState,
      refresh: () => void read(key),
      listed: () => attached.replied,
      // As the computer's cards: Composio changes are settings notices, a bot edit a bot one.
      interest: () => ({ botId, kinds: ['settings', 'bot'] })
    })
  }
  return () => {
    attached.readers -= 1
    if (attached.readers === 0) {
      attached.stop?.()
      attached.stop = null
      attached.client = null
      // The next showing may read through another client; it waits for that client's own reply.
      attached.replied = false
    }
  }
}

export function useMobileComposio(
  client: RpcClient | null,
  hostKey: string | null,
  botId: string
): MobileComposio {
  const key = hostKey ? keyOf(hostKey, botId) : null
  useEffect(() => (client && key ? attach(key, client, botId) : undefined), [client, key, botId])
  return useSyncExternalStore(
    listeners.subscribe,
    () => (key ? entries.get(key)?.view : null) ?? EMPTY
  )
}

/** Ends an app's wait here, since a read that fails keeps the last sign-ins. */
export function dropMobileComposioPending(hostKey: string, botId: string, app: string): void {
  const entry = entries.get(keyOf(hostKey, botId))
  const connections = entry?.view.connections
  if (entry && connections) {
    const pending = connections.pending.filter((wait) => wait.app !== app)
    entry.view = { ...entry.view, connections: { ...connections, pending } }
    listeners.notify()
  }
}

/** Reads the bot again after a change made from this phone. */
export function rereadMobileComposio(hostKey: string, botId: string): void {
  void read(keyOf(hostKey, botId))
}
