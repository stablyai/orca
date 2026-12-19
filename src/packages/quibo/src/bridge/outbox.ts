import { randomUUID } from 'node:crypto'
import { McpToolError, type MessagesClient } from './mcp-client'

export type OutgoingMessage =
  | { kind: 'send'; to: string; text: string; ticket?: string }
  | { kind: 'reply'; replyTo: string; text: string }

/** `uncertain` left this machine without an answer, so only the user may send it again. */
export type OutboxEntry = {
  id: string
  root: string
  message: OutgoingMessage
  state: 'queued' | 'sending' | 'uncertain' | 'failed'
  error?: string
}

export type OutboxStore = {
  load: () => Promise<OutboxEntry[] | null>
  save: (entries: OutboxEntry[]) => Promise<void>
}

export type OutboxResult =
  | { status: 'sent'; messageId: string | null }
  | { status: 'queued' | 'uncertain' }
  | { status: 'failed'; error: string }

export class OutboxError extends Error {}

const MAX_ENTRIES = 100
const MIN_RETRY_MS = 1000
const MAX_RETRY_MS = 6000

export function createOutbox({
  store,
  connect
}: {
  store: OutboxStore
  /** Rejects only while nothing has been sent. */
  connect: (root: string) => Promise<MessagesClient>
}) {
  let entries: OutboxEntry[] = []
  let loading: Promise<void> | undefined
  let saving: Promise<void> = Promise.resolve()
  let running: Promise<void> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let delay = MIN_RETRY_MS
  let offline = false
  let stopped = false
  const sentIds = new Map<string, string>()

  function load(): Promise<void> {
    loading ??= store.load().then(
      (saved) => {
        // A send that was interrupted by a restart may already be on the server.
        entries = (Array.isArray(saved) ? saved : []).map((entry) =>
          entry.state === 'sending' ? { ...entry, state: 'uncertain' } : entry
        )
      },
      (error) => {
        loading = undefined
        throw error
      }
    )
    return loading
  }

  function persist(): Promise<void> {
    saving = saving.catch(() => {}).then(() => store.save(entries.map((entry) => ({ ...entry }))))
    return saving
  }

  const remove = (entry: OutboxEntry) => {
    entries = entries.filter((other) => other !== entry)
  }

  async function deliver(client: MessagesClient, entry: OutboxEntry): Promise<void> {
    entry.state = 'sending'
    try {
      // Saved before the request, so a crash mid-send cannot send it twice.
      await persist()
    } catch (error) {
      entry.state = 'queued'
      throw error
    }
    const { message } = entry
    try {
      if (message.kind === 'send') {
        const { kind: _, ...outgoing } = message
        sentIds.set(entry.id, String((await client.sendMessage(outgoing)).id))
      } else {
        await client.reply(message.replyTo, message.text)
      }
      remove(entry)
    } catch (error) {
      if (error instanceof McpToolError) {
        entry.state = 'failed'
        entry.error = error.message
      } else {
        entry.state = 'uncertain'
      }
    }
    await persist().catch(() => {})
  }

  async function drain(): Promise<void> {
    await load()
    const unreachable = new Set<string>()
    for (;;) {
      const entry = entries.find((next) => next.state === 'queued' && !unreachable.has(next.root))
      if (!entry) {
        return
      }
      let client: MessagesClient
      try {
        client = await connect(entry.root)
      } catch {
        offline = true
        // The rest of this hub's queue waits behind it, which keeps the order.
        unreachable.add(entry.root)
        continue
      }
      offline = false
      try {
        // Discarded while connecting.
        if (entries.includes(entry)) {
          await deliver(client, entry)
        }
      } catch {
        unreachable.add(entry.root)
      } finally {
        await client.close().catch(() => {})
      }
    }
  }

  function schedule(): void {
    clearTimeout(timer)
    if (stopped || !entries.some((entry) => entry.state === 'queued')) {
      delay = MIN_RETRY_MS
      offline = false
      return
    }
    timer = setTimeout(() => void flush().catch(() => {}), delay)
    timer.unref?.()
    delay = Math.min(delay * 2, MAX_RETRY_MS)
  }

  function flush(): Promise<void> {
    running ??= drain().finally(() => {
      running = null
      schedule()
    })
    return running
  }

  return {
    flush,
    async submit(root: string, message: OutgoingMessage): Promise<OutboxResult> {
      await load()
      if (entries.length >= MAX_ENTRIES) {
        throw new OutboxError('Too many messages are waiting. Send or discard some first.')
      }
      const backlog = entries.some((other) => other.root === root && other.state === 'queued')
      const entry: OutboxEntry = { id: randomUUID(), root, message, state: 'queued' }
      entries.push(entry)
      try {
        await persist()
      } catch {
        remove(entry)
        throw new OutboxError('Could not save the message, so it was not sent.')
      }
      // Behind a backlog the caller must not wait for a connect timeout.
      const flushed = flush().catch(() => {})
      if (!backlog) {
        await flushed
      }
      const messageId = sentIds.get(entry.id) ?? null
      sentIds.clear()
      if (!entries.includes(entry)) {
        return { status: 'sent', messageId }
      }
      if (entry.state === 'failed') {
        // The caller is still there to show it and keep the draft.
        remove(entry)
        await persist().catch(() => {})
        return { status: 'failed', error: entry.error ?? 'The server rejected the message' }
      }
      return { status: entry.state === 'uncertain' ? 'uncertain' : 'queued' }
    },
    async status(): Promise<{ reconnecting: boolean; entries: OutboxEntry[] }> {
      await load()
      const queued = entries.some((entry) => entry.state === 'queued')
      return { reconnecting: offline && queued, entries: entries.map((entry) => ({ ...entry })) }
    },
    async resolve(id: string, action: 'retry' | 'discard'): Promise<void> {
      await load()
      const entry = entries.find((other) => other.id === id)
      if (!entry || entry.state === 'sending') {
        return
      }
      if (action === 'discard') {
        remove(entry)
      } else {
        entry.state = 'queued'
        delete entry.error
      }
      await persist()
      void flush().catch(() => {})
    },
    stop(): void {
      stopped = true
      clearTimeout(timer)
    }
  }
}
