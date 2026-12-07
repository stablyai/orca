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
}

type ActiveSlot = {
  path: string
  owner: string | undefined
  wanted: () => boolean
  abandoned: boolean
}

type SlotWaiter = {
  slot: ActiveSlot
  path: string
  owner: string | undefined
  wanted: () => boolean
  signal?: AbortSignal
  grant: (granted: boolean) => void
  cleanup: () => void
  settled: boolean
}

const activeSlots = new Set<ActiveSlot>()
const slotQueue = new Set<SlotWaiter>()
const queuedByOwner = new Map<string, Set<SlotWaiter>>()
const activeControllersByOwner = new Map<string, Set<AbortController>>()
const ownerlessControllers = new Set<AbortController>()
const queuedAbortablesByOwner = new Map<string, Set<() => void>>()

function addOwnerEntry<T>(map: Map<string, Set<T>>, owner: string, entry: T): void {
  const owned = map.get(owner) ?? new Set<T>()
  owned.add(entry)
  map.set(owner, owned)
}

function deleteOwnerEntry<T>(map: Map<string, Set<T>>, owner: string, entry: T): void {
  const owned = map.get(owner)
  owned?.delete(entry)
  if (owned?.size === 0) {
    map.delete(owner)
  }
}

export function registerAntigravityQueuedAbortable(
  owner: string | undefined,
  cancel: () => void
): () => void {
  if (owner === undefined) {
    return () => {}
  }
  addOwnerEntry(queuedAbortablesByOwner, owner, cancel)
  return () => deleteOwnerEntry(queuedAbortablesByOwner, owner, cancel)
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

/** Tracks an active prefetch controller so pane retirement or server stop cancels its timeout and FIFO wait at once. */
export function registerAntigravityPrefetchController(
  owner: string | undefined,
  controller: AbortController
): () => void {
  if (owner !== undefined) {
    addOwnerEntry(activeControllersByOwner, owner, controller)
    return () => deleteOwnerEntry(activeControllersByOwner, owner, controller)
  }
  ownerlessControllers.add(controller)
  return () => {
    ownerlessControllers.delete(controller)
  }
}

function enqueueWaiter(waiter: SlotWaiter): void {
  slotQueue.add(waiter)
  if (waiter.owner !== undefined) {
    addOwnerEntry(queuedByOwner, waiter.owner, waiter)
  }
}

function settleWaiter(waiter: SlotWaiter, granted: boolean): void {
  if (waiter.settled) {
    return
  }
  waiter.settled = true
  slotQueue.delete(waiter)
  if (waiter.owner !== undefined) {
    deleteOwnerEntry(queuedByOwner, waiter.owner, waiter)
  }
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
export function settleRetiredAntigravityTranscriptReads(owner?: string): void {
  if (owner !== undefined) {
    for (const controller of activeControllersByOwner.get(owner) ?? []) {
      controller.abort()
    }
    for (const waiter of queuedByOwner.get(owner) ?? []) {
      settleWaiter(waiter, false)
    }
    for (const cancel of queuedAbortablesByOwner.get(owner) ?? []) {
      cancel()
    }
    for (const slot of activeSlots) {
      if (slot.owner === owner && !slot.wanted()) {
        slot.abandoned = true
      }
    }
    if (areAllAntigravityReadSlotsAbandoned()) {
      settleAllSlotWaiters()
    }
    return
  }
  for (const controllers of activeControllersByOwner.values()) {
    for (const controller of controllers) {
      controller.abort()
    }
  }
  for (const controller of ownerlessControllers) {
    controller.abort()
  }
  settleAllSlotWaiters()
  for (const cancels of queuedAbortablesByOwner.values()) {
    for (const cancel of cancels) {
      cancel()
    }
  }
  for (const slot of activeSlots) {
    slot.abandoned = true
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
    settleRetiredAntigravityTranscriptReads(movedTo)
  } else if (paneKey === undefined) {
    state.antigravityCompletedTranscriptByPaneKey.clear()
    state.antigravityChildWorkByPaneKey.clear()
    state.antigravityTranscriptCache.origins.clear()
    state.antigravityTranscriptCache.prompts.clear()
  } else {
    deletePaneScopedCacheEntry(state.antigravityCompletedTranscriptByPaneKey, paneKey)
    deletePaneScopedCacheEntry(state.antigravityChildWorkByPaneKey, paneKey)
  }
  settleRetiredAntigravityTranscriptReads(paneKey)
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
  if (!wanted() || signal?.aborted || isAntigravityTranscriptPathStalled(path)) {
    return fallback
  }
  const slot: ActiveSlot = { path, owner, wanted, abandoned: false }
  if (activeSlots.size < MAX_CONCURRENT_TRANSCRIPT_READS) {
    activeSlots.add(slot)
  } else {
    if (areAllAntigravityReadSlotsAbandoned()) {
      return fallback
    }
    const granted = await new Promise<boolean>((grant) => {
      const waiter: SlotWaiter = {
        slot,
        path,
        owner,
        wanted,
        signal,
        grant,
        cleanup: () => {
          signal?.removeEventListener('abort', onWaitAbort)
        },
        settled: false
      }
      const onWaitAbort = (): void => settleWaiter(waiter, false)
      signal?.addEventListener('abort', onWaitAbort, { once: true })
      enqueueWaiter(waiter)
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
    return wanted() && !signal?.aborted ? await run() : fallback
  } finally {
    signal?.removeEventListener('abort', onActiveAbort)
    releaseSlot(slot)
  }
}
