// Ref-counted async watcher (fs.watch + adaptive 1s active / 3s idle poll) pushing Swarm updates.

import { watch, type FSWatcher } from 'node:fs'
import type { AntigravitySwarmStreamEvent } from '../../shared/antigravity-swarm/antigravity-swarm-types'
import type { LocatedSwarm } from './antigravity-swarm-paths'
import { antigravitySwarmStore, type AntigravitySwarmStore } from './antigravity-swarm-store'

const ACTIVE_POLL_MS = 1000
const IDLE_POLL_MS = 3000
const IDLE_THRESHOLD_MS = 10_000
const WATCH_DEBOUNCE_MS = 120

export type SwarmWatcherTargetResolver = () => Promise<
  { ok: true; located: LocatedSwarm | null } | { ok: false; reason: string }
>

type SubscriberEntry = {
  tail?: number
  etag?: string
  rosterKey?: string
  head?: number
  totalMessages?: number
  emit: (event: AntigravitySwarmStreamEvent) => void
}

type WatchChannel = {
  key: string
  resolver: SwarmWatcherTargetResolver
  subscribers: Set<SubscriberEntry>
  fsWatcher: FSWatcher | null
  watchedDir: string | null
  pollTimer: ReturnType<typeof setTimeout> | null
  debounceTimer: ReturnType<typeof setTimeout> | null
  lastActivityAt: number
  isWorking: boolean
  tickInFlight: boolean
  pendingTick: boolean
  disposed: boolean
}

export class AntigravitySwarmWatcher {
  private readonly channels = new Map<string, WatchChannel>()
  private readonly store: AntigravitySwarmStore

  constructor(store: AntigravitySwarmStore = antigravitySwarmStore) {
    this.store = store
  }

  subscribe(
    key: string,
    resolver: SwarmWatcherTargetResolver,
    options: { tail?: number; emit: (event: AntigravitySwarmStreamEvent) => void }
  ): () => void {
    let channel = this.channels.get(key)
    if (!channel) {
      channel = {
        key,
        resolver,
        subscribers: new Set(),
        fsWatcher: null,
        watchedDir: null,
        pollTimer: null,
        debounceTimer: null,
        lastActivityAt: Date.now(),
        isWorking: true,
        tickInFlight: false,
        pendingTick: false,
        disposed: false
      }
      this.channels.set(key, channel)
    }

    const sub: SubscriberEntry = { tail: options.tail, emit: options.emit }
    channel.subscribers.add(sub)
    this.triggerTick(channel)
    this.scheduleNextPoll(channel)

    let unsubscribed = false
    return () => {
      if (unsubscribed) {
        return
      }
      unsubscribed = true
      channel.subscribers.delete(sub)
      if (channel.subscribers.size === 0) {
        this.teardownChannel(channel)
      }
    }
  }

  getActiveChannelCount(): number {
    return this.channels.size
  }

  private ensureFsWatch(channel: WatchChannel, swarmDir: string | null): void {
    if (channel.watchedDir === swarmDir) {
      return
    }
    if (channel.fsWatcher) {
      try {
        channel.fsWatcher.close()
      } catch {
        // ignore close errors
      }
      channel.fsWatcher = null
      channel.watchedDir = null
    }
    if (!swarmDir || channel.disposed) {
      return
    }
    try {
      const watcher = watch(swarmDir, () => {
        if (channel.disposed || channel.debounceTimer) {
          return
        }
        channel.debounceTimer = setTimeout(() => {
          channel.debounceTimer = null
          if (!channel.disposed) {
            this.triggerTick(channel)
          }
        }, WATCH_DEBOUNCE_MS)
      })
      watcher.on('error', () => {
        if (channel.fsWatcher === watcher) {
          try {
            watcher.close()
          } catch {
            // ignore
          }
          channel.fsWatcher = null
          channel.watchedDir = null
        }
      })
      channel.fsWatcher = watcher
      channel.watchedDir = swarmDir
    } catch {
      // Fall back cleanly to adaptive polling if directory watch fails.
    }
  }

  private triggerTick(channel: WatchChannel): void {
    if (channel.disposed || channel.subscribers.size === 0) {
      return
    }
    if (channel.tickInFlight) {
      channel.pendingTick = true
      return
    }
    channel.tickInFlight = true
    void this.runTick(channel).finally(() => {
      channel.tickInFlight = false
      if (channel.pendingTick && !channel.disposed && channel.subscribers.size > 0) {
        channel.pendingTick = false
        this.triggerTick(channel)
      }
    })
  }

  private async runTick(channel: WatchChannel): Promise<void> {
    if (channel.disposed || channel.subscribers.size === 0) {
      return
    }
    const resolved = await channel.resolver()
    if (channel.disposed || channel.subscribers.size === 0) {
      return
    }
    if (!resolved.ok) {
      this.ensureFsWatch(channel, null)
      for (const sub of channel.subscribers) {
        if (sub.etag !== `error:${resolved.reason}`) {
          sub.etag = `error:${resolved.reason}`
          sub.emit({ type: 'error', reason: resolved.reason })
        }
      }
      return
    }
    if (!resolved.located) {
      this.ensureFsWatch(channel, null)
      channel.isWorking = false
      for (const sub of channel.subscribers) {
        if (sub.etag !== 'none') {
          sub.etag = 'none'
          sub.rosterKey = undefined
          sub.head = undefined
          sub.totalMessages = undefined
          sub.emit({ type: 'none' })
        }
      }
      return
    }

    this.ensureFsWatch(channel, resolved.located.swarmDir)
    let anyChanged = false
    let anyWorking = false

    for (const sub of channel.subscribers) {
      if (channel.disposed || !channel.subscribers.has(sub)) {
        break
      }
      const res = await this.store.readSwarm(resolved.located, {
        etag:
          sub.etag && sub.etag !== 'none' && !sub.etag.startsWith('error:') ? sub.etag : undefined,
        tail: sub.tail,
        sinceSeq: sub.head,
        knownCount: sub.totalMessages,
        rosterKey: sub.rosterKey
      })
      if (channel.disposed || !channel.subscribers.has(sub)) {
        continue
      }
      if (!res.ok) {
        sub.emit({ type: 'error', reason: res.error })
        continue
      }
      if (res.status === 'unchanged') {
        continue
      }
      if (res.status === 'none') {
        if (sub.etag !== 'none') {
          sub.etag = 'none'
          sub.rosterKey = undefined
          sub.head = undefined
          sub.totalMessages = undefined
          sub.emit({ type: 'none' })
          anyChanged = true
        }
        continue
      }
      if (res.status === 'snapshot' && res.snapshot && res.etag && res.rosterKey) {
        sub.etag = res.etag
        sub.rosterKey = res.rosterKey
        sub.head = res.snapshot.head
        sub.totalMessages = res.snapshot.totalMessages
        anyChanged = true
        if (res.snapshot.members.some((m) => !m.killed && m.status === 'working')) {
          anyWorking = true
        }
        sub.emit({
          type: 'snapshot',
          etag: res.etag,
          rosterKey: res.rosterKey,
          snapshot: res.snapshot
        })
      } else if (res.status === 'delta' && res.delta && res.etag && res.rosterKey) {
        sub.etag = res.etag
        sub.rosterKey = res.rosterKey
        sub.head = res.delta.head
        sub.totalMessages = res.delta.totalMessages
        anyChanged = true
        if (res.delta.members.some((m) => !m.killed && m.status === 'working')) {
          anyWorking = true
        }
        sub.emit({
          type: 'delta',
          etag: res.etag,
          rosterKey: res.rosterKey,
          delta: res.delta
        })
      }
    }

    if (anyChanged) {
      channel.lastActivityAt = Date.now()
      channel.isWorking = anyWorking
    }
  }

  private scheduleNextPoll(channel: WatchChannel): void {
    if (channel.disposed) {
      return
    }
    if (channel.pollTimer) {
      clearTimeout(channel.pollTimer)
    }
    const isActive = channel.isWorking || Date.now() - channel.lastActivityAt < IDLE_THRESHOLD_MS
    const intervalMs = isActive ? ACTIVE_POLL_MS : IDLE_POLL_MS
    channel.pollTimer = setTimeout(() => {
      channel.pollTimer = null
      if (channel.disposed) {
        return
      }
      this.triggerTick(channel)
      this.scheduleNextPoll(channel)
    }, intervalMs)
    if (typeof channel.pollTimer.unref === 'function') {
      channel.pollTimer.unref()
    }
  }

  private teardownChannel(channel: WatchChannel): void {
    channel.disposed = true
    if (channel.pollTimer) {
      clearTimeout(channel.pollTimer)
      channel.pollTimer = null
    }
    if (channel.debounceTimer) {
      clearTimeout(channel.debounceTimer)
      channel.debounceTimer = null
    }
    if (channel.fsWatcher) {
      try {
        channel.fsWatcher.close()
      } catch {
        // ignore
      }
      channel.fsWatcher = null
      channel.watchedDir = null
    }
    this.channels.delete(channel.key)
  }
}

export const antigravitySwarmWatcher = new AntigravitySwarmWatcher()
