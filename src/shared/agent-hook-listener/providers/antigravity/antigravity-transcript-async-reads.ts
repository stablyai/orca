import { stat } from 'node:fs/promises'
import type { HookListenerState } from '../../listener-state'
import {
  deletePaneScopedCacheEntry,
  movePaneScopedMapEntries
} from '../../pane-scoped-cache-entries'
import { readLastUserPromptFromTranscriptAsync } from '../../transcript-lines'
import { rememberAntigravityTranscriptPrompt } from './antigravity-transcript-prefetch-scope'

// Why: an open stalled by Windows real-time AV holds a libuv thread (4 by default); leave threads free for other work.
const MAX_CONCURRENT_TRANSCRIPT_READS = 2

type SlotWaiter = {
  owner: string | undefined
  wanted: () => boolean
  grant: (granted: boolean) => void
}

let readsInFlight = 0
const slotQueue = new Set<SlotWaiter>()
const queuedByOwner = new Map<string, Set<SlotWaiter>>()

function enqueueWaiter(waiter: SlotWaiter): void {
  slotQueue.add(waiter)
  if (waiter.owner !== undefined) {
    const owned = queuedByOwner.get(waiter.owner) ?? new Set()
    owned.add(waiter)
    queuedByOwner.set(waiter.owner, owned)
  }
}

function settleWaiter(waiter: SlotWaiter, granted: boolean): void {
  slotQueue.delete(waiter)
  if (waiter.owner !== undefined) {
    const owned = queuedByOwner.get(waiter.owner)
    owned?.delete(waiter)
    if (owned?.size === 0) {
      queuedByOwner.delete(waiter.owner)
    }
  }
  waiter.grant(granted)
}

/** Settles queued Antigravity transcript reads whose pane retired, or every queued read on server stop. */
export function settleRetiredAntigravityTranscriptReads(owner?: string): void {
  if (owner !== undefined) {
    for (const waiter of queuedByOwner.get(owner) ?? []) {
      settleWaiter(waiter, false)
    }
    return
  }
  for (const waiter of slotQueue) {
    settleWaiter(waiter, false)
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

function releaseSlot(): void {
  for (const next of slotQueue) {
    const granted = next.wanted()
    settleWaiter(next, granted)
    if (granted) {
      return
    }
  }
  readsInFlight -= 1
}

async function withTranscriptReadSlot<T>(
  owner: string | undefined,
  wanted: () => boolean,
  run: () => Promise<T>,
  fallback: T
): Promise<T> {
  if (!wanted()) {
    return fallback
  }
  if (readsInFlight < MAX_CONCURRENT_TRANSCRIPT_READS) {
    readsInFlight += 1
  } else {
    const granted = await new Promise<boolean>((grant) => enqueueWaiter({ owner, wanted, grant }))
    if (!granted) {
      return fallback
    }
  }
  try {
    return wanted() ? await run() : fallback
  } finally {
    releaseSlot()
  }
}

type CoalescedRead<T> = {
  wantedFns: Set<() => boolean>
  promise: Promise<T>
}

/** For content that never changes once written: shares one in-flight async read per path so bursts or stalled AV opens never pile onto libuv. */
export function createCoalescedAntigravityReader<T>() {
  const inFlightReads = new Map<string, CoalescedRead<T>>()
  return (
    key: string,
    owner: string | undefined,
    wanted: () => boolean,
    run: (keepReading: () => boolean) => Promise<T>,
    fallback: T
  ): Promise<T> => {
    const existing = inFlightReads.get(key)
    if (existing) {
      existing.wantedFns.add(wanted)
      return existing.promise.finally(() => {
        existing.wantedFns.delete(wanted)
      })
    }
    const wantedFns = new Set<() => boolean>([wanted])
    const anyWanted = (): boolean => {
      for (const fn of wantedFns) {
        if (fn()) {
          return true
        }
      }
      return false
    }
    const promise = withTranscriptReadSlot(
      owner,
      anyWanted,
      () => run(anyWanted),
      fallback
    ).finally(() => {
      if (inFlightReads.get(key) === entry) {
        inFlightReads.delete(key)
      }
    })
    const entry: CoalescedRead<T> = { wantedFns, promise }
    inFlightReads.set(key, entry)
    return promise.finally(() => {
      wantedFns.delete(wanted)
    })
  }
}

/** For content that grows: a hook never takes a read begun before it arrived, so same-path reads run one at a time, each for its own hook. */
export function createSerializedAntigravityReader<T>() {
  const tails = new Map<string, Promise<T>>()
  return (
    key: string,
    owner: string | undefined,
    wanted: () => boolean,
    run: (keepReading: () => boolean) => Promise<T>,
    fallback: T
  ): Promise<T> => {
    const read = (): Promise<T> =>
      withTranscriptReadSlot(owner, wanted, () => run(wanted), fallback)
    const previous = tails.get(key)
    const tail: Promise<T> = (previous ? previous.then(read, read) : read()).finally(() => {
      if (tails.get(key) === tail) {
        tails.delete(key)
      }
    })
    tails.set(key, tail)
    return tail
  }
}

export async function readAntigravityUserPromptWithStatCache(
  state: HookListenerState,
  transcriptPath: string,
  keepReading: () => boolean
): Promise<string | undefined> {
  const stats = await stat(transcriptPath).catch(() => undefined)
  if (!stats?.isFile() || !keepReading()) {
    return undefined
  }
  const cached = state.antigravityTranscriptCache.prompts.get(transcriptPath)
  if (
    cached &&
    cached.ino === stats.ino &&
    cached.size === stats.size &&
    cached.mtimeMs === stats.mtimeMs
  ) {
    return cached.prompt
  }
  // Why: Windows reports ino 0 on some network and FAT volumes, which proves nothing about file identity.
  const incremental =
    cached !== undefined && cached.ino !== 0 && cached.ino === stats.ino && stats.size > cached.size
  let hadError = false
  const found = await readLastUserPromptFromTranscriptAsync(
    transcriptPath,
    keepReading,
    incremental ? cached.size : undefined,
    () => {
      hadError = true
    }
  )
  const prompt = found ?? (incremental && !hadError ? cached.prompt : undefined)
  if (!hadError && keepReading()) {
    rememberAntigravityTranscriptPrompt(state, transcriptPath, {
      ino: stats.ino,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      prompt
    })
  }
  return prompt
}
