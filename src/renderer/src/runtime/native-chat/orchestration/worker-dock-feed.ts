import { HOSTS_BEFORE, isMethodMissing, isRefusedByHost } from '#shared/older-versions/hosts-before'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import { useCallback, useSyncExternalStore } from 'react'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkerDockPresence } from '#shared/agent-session/background-tasks/agent-session-background-task-wire'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { WorkerDockSnapshot, type WorkerDockEntry } from '#shared/orchestration/dock/worker-dock'
import { toClientPaneKey } from '@/runtime/activity-marks/activity-mark-client-pane-key'
import { currentOnOlderHosts } from './worker-dock-older-host-roster'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

type State = {
  snapshot: WorkerDockSnapshot | null
  available: boolean
  retryingInitialStartup: boolean
  rows: ReadonlyMap<string, WorkerDockEntry>
  /** Counts every publication that lost the feed. It is read live, so a loss and a recovery
   *  published before React renders still show as a change. */
  losses: number
}
const EMPTY: State = {
  snapshot: null,
  available: true,
  retryingInitialStartup: false,
  rows: new Map(),
  losses: 0
}

function isPermanentWorkerDockError(error: unknown): boolean {
  return (
    isMethodMissing(error, HOSTS_BEFORE.v1_4_272) ||
    isRefusedByHost(error) ||
    hasRuntimeRpcErrorCode(error, 'forbidden') ||
    hasRuntimeRpcErrorCode(error, 'unsupported_method') ||
    hasRuntimeRpcErrorCode(error, 'unsupported')
  )
}

function seedSnapshotFromPrior(snapshot: WorkerDockSnapshot): WorkerDockSnapshot {
  return {
    ...snapshot,
    rows: [],
    identities: snapshot.identities.map((identity) => ({
      ...identity,
      ownerActionsAvailable: false
    }))
  }
}

class WorkerDockFeed {
  state = EMPTY
  live = false
  private listeners = new Set<() => void>()
  private details = new Set<() => void>()
  private detailed = false
  private stop: (() => void) | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private aging: ReturnType<typeof setTimeout> | undefined
  private generation = 0
  private active = false
  private clockOffsetMs = 0
  get unused(): boolean {
    return this.listeners.size === 0
  }
  private loading = new Map<string, Promise<void>>()
  private seeded = false
  constructor(
    readonly target: RuntimeClientTarget,
    readonly party: string,
    initialSnapshot?: WorkerDockSnapshot
  ) {
    if (initialSnapshot) {
      this.seeded = true
      this.state = { ...EMPTY, snapshot: initialSnapshot }
    }
  }
  /** Dates a paired host's run times on this computer's clock; changedAt stays on the host's, because it sorts beside the chat's own rows. */
  private onClientClock(snapshot: WorkerDockSnapshot): WorkerDockSnapshot {
    if (this.target.kind === 'local' || snapshot.hostNow === undefined) {
      return snapshot
    }
    const offset = Date.now() - snapshot.hostNow
    // Delivery jitter must not date unchanged rows anew.
    if (Math.abs(offset - this.clockOffsetMs) >= 1000) {
      this.clockOffsetMs = offset
    }
    const shift = this.clockOffsetMs
    if (shift === 0) {
      return snapshot
    }
    return {
      ...snapshot,
      rows: snapshot.rows.map((row) => ({
        ...row,
        startedAt: row.startedAt === null ? null : row.startedAt + shift,
        ...(row.progressUpdatedAt === undefined
          ? {}
          : { progressUpdatedAt: row.progressUpdatedAt + shift })
      }))
    }
  }
  private publish(
    snapshot: WorkerDockSnapshot | null,
    available: boolean,
    retryingInitialStartup = false
  ): void {
    if (
      snapshot &&
      !this.seeded &&
      this.state.snapshot &&
      snapshot.revision < this.state.snapshot.revision
    ) {
      return
    }
    if (snapshot) {
      this.seeded = false
    }
    // Hosts predating currentOnly still include settled entries in the same snapshot.
    if (snapshot && !snapshot.currentOnly) {
      const now = Date.now()
      const { kept, nextExpiry } = currentOnOlderHosts(snapshot.identities, now)
      if (kept.size !== snapshot.identities.length) {
        snapshot = {
          ...snapshot,
          identities: snapshot.identities.filter((row) => kept.has(row.id)),
          rows: snapshot.rows.filter((row) => kept.has(row.id))
        }
      }
      // An older host sends nothing when a row ages out, so the feed wakes itself for the next one.
      clearTimeout(this.aging)
      this.aging =
        nextExpiry === undefined
          ? undefined
          : setTimeout(() => {
              if (this.listeners.size && this.state.snapshot) {
                this.publish(this.state.snapshot, this.state.available)
              }
            }, nextExpiry - now)
    } else if (snapshot) {
      clearTimeout(this.aging)
    }
    const rows = new Map(this.state.rows)
    for (const sent of snapshot?.rows ?? []) {
      // A paired host names panes by its own keys; this client files their status under its mirrors.
      const row =
        sent.paneKey !== undefined && this.target.kind === 'environment'
          ? { ...sent, paneKey: toClientPaneKey(sent.paneKey) }
          : sent
      const previous = rows.get(row.id)
      rows.set(
        row.id,
        previous && JSON.stringify(previous) === JSON.stringify(row) ? previous : row
      )
    }
    // Keep only the neighboring detail window; identities and counts remain metadata-only.
    if (rows.size > 100 && snapshot) {
      const keep = new Set(snapshot.rows.map((row) => row.id))
      for (const key of rows.keys()) {
        if (rows.size <= 100) {
          break
        }
        if (!keep.has(key)) {
          rows.delete(key)
        }
      }
    }
    this.live = this.active
    this.state = {
      snapshot: snapshot ?? this.state.snapshot,
      available,
      retryingInitialStartup,
      rows,
      losses: this.state.losses + (available ? 0 : 1)
    }
    for (const listener of this.listeners) {
      listener()
    }
  }
  private open(): void {
    if (!this.listeners.size || this.active) {
      return
    }
    clearTimeout(this.retry)
    this.retry = undefined
    this.active = true
    this.live = false
    const generation = ++this.generation
    const live = () => generation === this.generation && this.listeners.size > 0
    const lose = (error?: unknown) => {
      if (!live()) {
        return
      }
      ++this.generation
      this.active = false
      this.live = false
      this.stop?.()
      this.stop = undefined
      const retryable = !isPermanentWorkerDockError(error)
      const retryingInitialStartup =
        retryable &&
        !hasRuntimeRpcErrorCode(error, 'invalid_runtime_response') &&
        this.target.kind === 'environment' &&
        this.state.snapshot === null &&
        this.state.losses === 0
      if (retryable) {
        this.retry = setTimeout(() => this.open(), 5000)
      }
      this.publish(null, false, retryingInitialStartup)
    }
    void subscribeRuntimeRpc(
      this.target,
      'orchestration.workerDockSubscribe',
      { party: this.party, includeRows: this.detailed, currentOnly: true },
      {
        onEvent: (value) => {
          if (!live()) {
            return
          }
          const parsed = WorkerDockSnapshot.safeParse(value)
          if (parsed.success) {
            this.publish(this.onClientClock(parsed.data), !parsed.data.unavailable)
          } else {
            lose({ code: 'invalid_runtime_response' })
          }
        },
        onError: lose,
        onClose: lose
      }
    ).then((handle) => {
      if (live()) {
        this.stop = handle.unsubscribe
      } else {
        handle.unsubscribe()
      }
    }, lose)
  }
  private reconcile(): void {
    const detailed = this.details.size > 0
    if (detailed !== this.detailed) {
      ++this.generation
      this.active = false
      this.stop?.()
      this.stop = undefined
      this.detailed = detailed
    }
    this.open()
  }
  subscribe = (listener: () => void, detailed: boolean): (() => void) => {
    this.listeners.add(listener)
    if (detailed) {
      this.details.add(listener)
    }
    this.reconcile()
    return () => {
      this.listeners.delete(listener)
      this.details.delete(listener)
      queueMicrotask(() => {
        if (!this.listeners.size) {
          ++this.generation
          this.active = false
          this.live = false
          clearTimeout(this.retry)
          this.retry = undefined
          clearTimeout(this.aging)
          this.aging = undefined
          this.stop?.()
          this.stop = undefined
          if (this.state.retryingInitialStartup) {
            this.state = { ...this.state, retryingInitialStartup: false }
          }
        } else {
          this.reconcile()
        }
      })
    }
  }
  read = (): State => this.state
  /** One read per anchor at a time: a second ask while it runs waits on the same read, so a caller
   *  counting its tries counts real requests. */
  window = (anchor: string): Promise<void> => {
    if (!this.listeners.size) {
      return Promise.resolve()
    }
    const running = this.loading.get(anchor)
    if (running) {
      return running
    }
    const read = this.readWindow(anchor).finally(() => {
      this.loading.delete(anchor)
    })
    this.loading.set(anchor, read)
    return read
  }
  private async readWindow(anchor: string): Promise<void> {
    const generation = this.generation
    const revision = this.seeded ? undefined : this.state.snapshot?.revision
    try {
      const result = await callRuntimeRpc(this.target, 'orchestration.workerDockRead', {
        party: this.party,
        revision,
        anchor,
        currentOnly: true
      })
      if (generation === this.generation && this.listeners.size) {
        this.publish(this.onClientClock(WorkerDockSnapshot.parse(result)), true)
      }
    } catch {
      if (
        generation === this.generation &&
        (this.seeded ? revision === undefined : this.state.snapshot?.revision === revision)
      ) {
        this.publish(null, false)
      }
    }
  }
}
const feeds = new Map<string, WorkerDockFeed>()

function findPriorAcceptedSnapshot(
  sessionPrefix: string,
  excludeKey: string
): WorkerDockSnapshot | undefined {
  let prior: WorkerDockSnapshot | undefined
  for (const [cachedKey, cached] of feeds) {
    if (cachedKey === excludeKey || !cachedKey.startsWith(sessionPrefix)) {
      continue
    }
    const snapshot = cached.state.snapshot
    if (
      (cached.live || !cached.unused) &&
      snapshot &&
      !snapshot.unavailable &&
      (snapshot.identities.length > 0 || (snapshot.elsewhere?.length ?? 0) > 0)
    ) {
      prior = snapshot
    }
  }
  return prior
}

export function getOrCreateWorkerDockFeed(
  target: RuntimeClientTarget,
  sessionId: string,
  presence?: WorkerDockPresence
): WorkerDockFeed | undefined {
  const sessionPrefix = `${target.kind === 'local' ? 'local' : target.environmentId}\0${sessionId}\0`
  const key = `${sessionPrefix}${presence?.revision.split(':')[0] ?? ''}`
  let feed = feeds.get(key)
  if (!feed && presence && isOrcaSessionId(sessionId)) {
    const priorSnapshot = findPriorAcceptedSnapshot(sessionPrefix, key)
    feed = new WorkerDockFeed(
      target,
      formatOrcaSessionAddress(sessionId),
      priorSnapshot ? seedSnapshotFromPrior(priorSnapshot) : undefined
    )
    feeds.set(key, feed)
    if (feeds.size > 32) {
      for (const [cachedKey, cached] of feeds) {
        if (feeds.size <= 32) {
          break
        }
        if (cachedKey !== key && cached.unused) {
          feeds.delete(cachedKey)
        }
      }
    }
  }
  return feed
}

export function useWorkerDockFeed(
  target: RuntimeClientTarget,
  sessionId: string,
  visible: boolean,
  presence?: WorkerDockPresence,
  detailed = true
) {
  const windowVisible = useSyncExternalStore(
    subscribeWindowParkVisibility,
    getWindowParkVisible,
    getWindowParkVisible
  )
  const feed = getOrCreateWorkerDockFeed(target, sessionId, presence)
  const subscribe = useCallback(
    (listener: () => void) =>
      visible && windowVisible && presence && feed
        ? feed.subscribe(listener, detailed)
        : subscribeToNothing(),
    [feed, visible, windowVisible, presence, detailed]
  )
  const read = useCallback(() => feed?.read() ?? EMPTY, [feed])
  const value = useSyncExternalStore(subscribe, read)
  // The live loss count, not the rendered one: a press compares it from start to activation.
  const readLosses = useCallback(() => feed?.read().losses ?? 0, [feed])
  return { ...value, party: feed?.party ?? null, loadWindow: feed?.window, readLosses }
}

export { useWorkerDockColdSeed } from './use-worker-dock-cold-seed'
