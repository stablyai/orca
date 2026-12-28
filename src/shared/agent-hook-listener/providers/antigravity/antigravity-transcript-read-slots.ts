import type { HookListenerState } from '../../listener-state'
import {
  deletePaneScopedCacheEntry,
  movePaneScopedMapEntries
} from '../../pane-scoped-cache-entries'

// Why: an open stalled by Windows real-time AV holds a libuv thread (4 by default); leave threads free for other work.
const MAX_CONCURRENT_TRANSCRIPT_READS = 2

export type AntigravityReadSlotOptions = {
  path?: string
  signal?: AbortSignal
  state?: HookListenerState
}

type ActiveSlot = {
  path: string
  owner: string | undefined
  state: HookListenerState | undefined
  wanted: () => boolean
  abandoned: boolean
}

type SlotWaiter = {
  slot: ActiveSlot
  path: string
  wanted: () => boolean
  signal?: AbortSignal
  grant: (granted: boolean) => void
  cleanup: () => void
  settled: boolean
}

type ScopeKey = HookListenerState | null
type OwnerKey = string | null

const activeSlots = new Set<ActiveSlot>()
const slotQueue = new Set<SlotWaiter>()
const cancelablesByScope = new Map<ScopeKey, Map<OwnerKey, Set<() => void>>>()

function registerCancelable(
  state: HookListenerState | undefined,
  owner: string | undefined,
  cancel: () => void
): () => void {
  const scope: ScopeKey = state ?? null
  const key: OwnerKey = owner ?? null
  const byOwner = cancelablesByScope.get(scope) ?? new Map<OwnerKey, Set<() => void>>()
  const owned = byOwner.get(key) ?? new Set<() => void>()
  owned.add(cancel)
  byOwner.set(key, owned)
  cancelablesByScope.set(scope, byOwner)
  return () => {
    owned.delete(cancel)
    if (owned.size === 0) {
      byOwner.delete(key)
    }
    if (byOwner.size === 0) {
      cancelablesByScope.delete(scope)
    }
  }
}

function runScopedCancelables(
  state: HookListenerState | undefined,
  owner: string | undefined
): void {
  const scopes = state !== undefined ? [cancelablesByScope.get(state)] : cancelablesByScope.values()
  for (const byOwner of scopes) {
    if (!byOwner) {
      continue
    }
    const sets = owner !== undefined ? [byOwner.get(owner)] : byOwner.values()
    for (const owned of sets) {
      for (const cancel of owned ?? []) {
        cancel()
      }
    }
  }
}

export function registerAntigravityQueuedAbortable(
  state: HookListenerState | undefined,
  owner: string | undefined,
  cancel: () => void
): () => void {
  return owner === undefined ? () => {} : registerCancelable(state, owner, cancel)
}

/** Tracks an active prefetch controller scoped to its listener state so pane retirement or server stop cancels it at once. */
export function registerAntigravityPrefetchController(
  state: HookListenerState | undefined,
  owner: string | undefined,
  controller: AbortController
): () => void {
  return registerCancelable(state, owner, () => controller.abort())
}

/** True when an abandoned/timed-out read still holds a slot on `path`, so later reads fail fast instead of piling up. */
export function isAntigravityTranscriptPathStalled(path: string): boolean {
  if (!path) {
    return false
  }
  for (const slot of activeSlots) {
    if ((slot.abandoned || !slot.wanted()) && slot.path === path) {
      return true
    }
  }
  return false
}

export function areAllAntigravityReadSlotsAbandoned(): boolean {
  if (activeSlots.size < MAX_CONCURRENT_TRANSCRIPT_READS) {
    return false
  }
  for (const slot of activeSlots) {
    if (!slot.abandoned && slot.wanted()) {
      return false
    }
  }
  return true
}

function settleWaiter(waiter: SlotWaiter, granted: boolean): void {
  if (waiter.settled) {
    return
  }
  waiter.settled = true
  slotQueue.delete(waiter)
  waiter.cleanup()
  waiter.grant(granted)
}

function settleAllSlotWaiters(): void {
  for (const waiter of slotQueue) {
    settleWaiter(waiter, false)
  }
}

function settlePathSlotWaiters(path: string): void {
  for (const waiter of slotQueue) {
    if (waiter.path === path) {
      settleWaiter(waiter, false)
    }
  }
}

/** Settles queued Antigravity transcript reads whose pane retired, or every queued read on server stop. */
export function settleRetiredAntigravityTranscriptReads(
  owner?: string,
  state?: HookListenerState
): void {
  runScopedCancelables(state, owner)
  if (owner === undefined && state === undefined) {
    settleAllSlotWaiters()
  }
  for (const slot of activeSlots) {
    const matchesState = state === undefined || slot.state === state
    const matchesOwner = owner === undefined || slot.owner === owner
    if (matchesState && matchesOwner && (owner === undefined || !slot.wanted())) {
      slot.abandoned = true
    }
  }
  if (areAllAntigravityReadSlotsAbandoned()) {
    settleAllSlotWaiters()
  }
}

/** Ends, moves, or clears a pane's Antigravity transcript state and settles its queued async reads. */
export function retireAntigravityPaneTranscripts(
  state: HookListenerState,
  paneKey?: string,
  movedTo?: string
): void {
  if (paneKey !== undefined && movedTo !== undefined) {
    movePaneScopedMapEntries(state.antigravityCompletedTranscriptByPaneKey, paneKey, movedTo)
    movePaneScopedMapEntries(state.antigravityChildWorkByPaneKey, paneKey, movedTo)
    settleRetiredAntigravityTranscriptReads(movedTo, state)
  } else if (paneKey === undefined) {
    state.antigravityCompletedTranscriptByPaneKey.clear()
    state.antigravityChildWorkByPaneKey.clear()
    state.antigravityTranscriptCache.origins.clear()
    state.antigravityTranscriptCache.prompts.clear()
  } else {
    deletePaneScopedCacheEntry(state.antigravityCompletedTranscriptByPaneKey, paneKey)
    deletePaneScopedCacheEntry(state.antigravityChildWorkByPaneKey, paneKey)
  }
  settleRetiredAntigravityTranscriptReads(paneKey, state)
}

function releaseSlot(released: ActiveSlot): void {
  activeSlots.delete(released)
  if (activeSlots.size >= MAX_CONCURRENT_TRANSCRIPT_READS) {
    return
  }
  for (const next of slotQueue) {
    const granted =
      next.wanted() && !next.signal?.aborted && !isAntigravityTranscriptPathStalled(next.path)
    if (granted) {
      // Reserve synchronously before resuming next's microtask so activeSlots never overshoots.
      activeSlots.add(next.slot)
    }
    settleWaiter(next, granted)
    if (granted) {
      return
    }
  }
}

export async function withAntigravityTranscriptReadSlot<T>(
  owner: string | undefined,
  wanted: () => boolean,
  run: () => Promise<T>,
  fallback: T,
  options?: AntigravityReadSlotOptions
): Promise<T> {
  const path = options?.path ?? ''
  const signal = options?.signal
  const state = options?.state
  if (!wanted() || signal?.aborted || isAntigravityTranscriptPathStalled(path)) {
    return fallback
  }
  const slot: ActiveSlot = { path, owner, state, wanted, abandoned: false }
  if (activeSlots.size < MAX_CONCURRENT_TRANSCRIPT_READS) {
    activeSlots.add(slot)
  } else {
    if (areAllAntigravityReadSlotsAbandoned()) {
      return fallback
    }
    const granted = await new Promise<boolean>((grant) => {
      const onWaitAbort = (): void => settleWaiter(waiter, false)
      const unregister =
        owner !== undefined || state !== undefined
          ? registerCancelable(state, owner, onWaitAbort)
          : () => {}
      const waiter: SlotWaiter = {
        slot,
        path,
        wanted,
        signal,
        grant,
        cleanup: () => {
          unregister()
          signal?.removeEventListener('abort', onWaitAbort)
        },
        settled: false
      }
      signal?.addEventListener('abort', onWaitAbort, { once: true })
      slotQueue.add(waiter)
    })
    if (!granted) {
      return fallback
    }
  }
  const onActiveAbort = (): void => {
    slot.abandoned = true
    if (path) {
      settlePathSlotWaiters(path)
    }
    if (areAllAntigravityReadSlotsAbandoned()) {
      settleAllSlotWaiters()
    }
  }
  if (signal?.aborted) {
    slot.abandoned = true
  } else {
    signal?.addEventListener('abort', onActiveAbort, { once: true })
  }
  try {
    return wanted() && !signal?.aborted && !isAntigravityTranscriptPathStalled(path)
      ? await run()
      : fallback
  } finally {
    signal?.removeEventListener('abort', onActiveAbort)
    releaseSlot(slot)
  }
}
