import { randomUUID } from 'node:crypto'
import type { ProviderRelayInfo } from '../protocol/daemon-provider-relay-protocol'
import { MAX_LISTED_CHAT_KEYS } from './provider-relay-chat-index'
import type { ProviderRelayDirectory as Prepared } from './provider-relay-directory'

export type RelayHostOptions = {
  /** `<daemon runtime dir>`; spools and the ownership journal live under its `chat-relay/`. */
  runtimeDir: string
  appVersion: string | null
  entryPath: string | null
  /** Echoed in spawn and list replies so a client knows which daemon start holds an agent. */
  daemonInstance?: string | null
  /** Holds a tool relay front (only where the relay protocol is advertised). */
  toolRelayFront?: boolean
  platform?: NodeJS.Platform
  acceptsWork: () => boolean
  onLiveCountChanged: () => void
  log: (event: string, details?: Record<string, unknown>) => void
  prepareDirectory?: () => Promise<Prepared>
}

export type PendingProviderRelaySpawn = {
  reservationId: string
  chatKey: string
  clientId: string | null
  agent: string | null
  startedAtMs: number
  cancelled: boolean
}

/** Tracks in-flight `relaySpawn` calls awaiting `prepare()` so concurrent restarts see the chat as active. */
export class ProviderRelayPendingSpawns {
  private readonly byChat = new Map<string, Set<PendingProviderRelaySpawn>>()
  private readonly byClient = new Map<string, Set<PendingProviderRelaySpawn>>()

  constructor(private readonly onBecameEmpty: () => void) {}

  get size(): number {
    return this.byChat.size
  }

  reserve(
    chatKey: string,
    agent: string | null,
    clientId: string | null
  ): PendingProviderRelaySpawn {
    const entry: PendingProviderRelaySpawn = {
      reservationId: `pending-${process.pid}-${randomUUID()}`,
      chatKey,
      clientId,
      agent,
      startedAtMs: Date.now(),
      cancelled: false
    }
    const chatSet = this.byChat.get(chatKey) ?? new Set<PendingProviderRelaySpawn>()
    chatSet.add(entry)
    this.byChat.set(chatKey, chatSet)
    if (clientId !== null) {
      const clientSet = this.byClient.get(clientId) ?? new Set<PendingProviderRelaySpawn>()
      clientSet.add(entry)
      this.byClient.set(clientId, clientSet)
    }
    return entry
  }

  release(entry: PendingProviderRelaySpawn): void {
    let removed = false
    const chatSet = this.byChat.get(entry.chatKey)
    if (chatSet?.delete(entry)) {
      removed = true
      if (chatSet.size === 0) {
        this.byChat.delete(entry.chatKey)
      }
    }
    if (entry.clientId !== null) {
      const clientSet = this.byClient.get(entry.clientId)
      if (clientSet?.delete(entry) && clientSet.size === 0) {
        this.byClient.delete(entry.clientId)
      }
    }
    if (removed && this.byChat.size === 0) {
      this.onBecameEmpty()
    }
  }

  cancelForClient(clientId: string): void {
    const entries = this.byClient.get(clientId)
    if (!entries) {
      return
    }
    for (const entry of entries) {
      entry.cancelled = true
      this.release(entry)
    }
  }

  listedForChats(chatKeys: unknown): ProviderRelayInfo[] {
    if (!Array.isArray(chatKeys) || chatKeys.length > MAX_LISTED_CHAT_KEYS) {
      return []
    }
    const seen = new Set<string>()
    const result: ProviderRelayInfo[] = []
    for (const key of chatKeys) {
      if (typeof key !== 'string' || seen.has(key)) {
        continue
      }
      seen.add(key)
      for (const pending of this.byChat.get(key) ?? []) {
        result.push({
          relayId: pending.reservationId,
          chatKey: pending.chatKey,
          agent: pending.agent,
          pid: null,
          spawnedAtMs: pending.startedAtMs,
          attached: false,
          exit: null,
          nextSeq: 1,
          ackedSeq: 0,
          pendingCount: 0
        })
      }
    }
    return result
  }

  dispose(): void {
    for (const entries of this.byChat.values()) {
      for (const entry of entries) {
        entry.cancelled = true
      }
    }
    this.byChat.clear()
    this.byClient.clear()
  }
}

export function relaySpawnErrorResult(error: (Error & { code?: unknown }) | null): {
  spawnError: { code: string; message: string }
} {
  return {
    spawnError: {
      code: typeof error?.code === 'string' ? error.code : 'UNKNOWN',
      message: error?.message ?? 'Provider launch failed'
    }
  }
}
