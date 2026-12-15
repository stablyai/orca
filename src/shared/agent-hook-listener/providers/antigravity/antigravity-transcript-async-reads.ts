import { readAntigravityUserPromptWithStatCache } from './antigravity-transcript-prefetch-scope'
import {
  areAllAntigravityReadSlotsAbandoned,
  isAntigravityTranscriptPathStalled,
  registerAntigravityPrefetchController,
  registerAntigravityQueuedAbortable,
  retireAntigravityPaneTranscripts,
  settleRetiredAntigravityTranscriptReads,
  withAntigravityTranscriptReadSlot,
  type AntigravityReadSlotOptions
} from './antigravity-transcript-read-slots'

export {
  areAllAntigravityReadSlotsAbandoned,
  isAntigravityTranscriptPathStalled,
  readAntigravityUserPromptWithStatCache,
  registerAntigravityPrefetchController,
  retireAntigravityPaneTranscripts,
  settleRetiredAntigravityTranscriptReads,
  withAntigravityTranscriptReadSlot,
  type AntigravityReadSlotOptions
}

type CoalescedRead<T> = {
  wantedFns: Set<() => boolean>
  anyWanted: () => boolean
  abandoned: boolean
  onCallerCancelled: () => void
  promise: Promise<T>
}

function attachCoalescedCaller<T>(
  entry: CoalescedRead<T>,
  wanted: () => boolean,
  fallback: T,
  signal: AbortSignal | undefined
): Promise<T> {
  if (!signal) {
    return entry.promise.finally(() => {
      entry.wantedFns.delete(wanted)
    })
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (cb: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      signal.removeEventListener('abort', onAbort)
      entry.wantedFns.delete(wanted)
      cb()
    }
    const onAbort = (): void =>
      finish(() => {
        entry.onCallerCancelled()
        resolve(fallback)
      })
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    entry.promise.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error))
    )
  })
}

/** For content that never changes once written: shares one in-flight async read per path so bursts or stalled AV opens never pile onto libuv. */
export function createCoalescedAntigravityReader<T>() {
  const inFlightReads = new Map<string, CoalescedRead<T>>()
  return (
    key: string,
    owner: string | undefined,
    wanted: () => boolean,
    run: (keepReading: () => boolean) => Promise<T>,
    fallback: T,
    options?: AntigravityReadSlotOptions
  ): Promise<T> => {
    const signal = options?.signal
    const path = options?.path ?? key
    if (!wanted() || signal?.aborted || isAntigravityTranscriptPathStalled(path)) {
      return Promise.resolve(fallback)
    }
    const existing = inFlightReads.get(key)
    if (existing) {
      if (existing.abandoned || !existing.anyWanted()) {
        return Promise.resolve(fallback)
      }
      existing.wantedFns.add(wanted)
      return attachCoalescedCaller(existing, wanted, fallback, signal)
    }
    if (areAllAntigravityReadSlotsAbandoned()) {
      return Promise.resolve(fallback)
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
    const entryController = new AbortController()
    // Shared reads stay ownerless when callers pass AbortSignals so one pane retiring cannot drop another live pane's joiner.
    const slotOwner = signal ? undefined : owner
    const promise = withAntigravityTranscriptReadSlot(
      slotOwner,
      anyWanted,
      () => run(anyWanted),
      fallback,
      { ...options, path, signal: entryController.signal }
    ).finally(() => {
      if (inFlightReads.get(key) === entry) {
        inFlightReads.delete(key)
      }
    })
    const entry: CoalescedRead<T> = {
      wantedFns,
      anyWanted,
      abandoned: false,
      onCallerCancelled: () => {
        if (!anyWanted()) {
          entry.abandoned = true
          entryController.abort()
        }
      },
      promise
    }
    inFlightReads.set(key, entry)
    return attachCoalescedCaller(entry, wanted, fallback, signal)
  }
}

type SerializedEntry<T> = {
  owner: string | undefined
  path: string
  wanted: () => boolean
  options?: AntigravityReadSlotOptions
  run: (keepReading: () => boolean) => Promise<T>
  fallback: T
  resolve: (value: T) => void
  reject: (reason: unknown) => void
  cleanup: () => void
  settled: boolean
}

type SerializedPathState<T> = {
  active: { abandoned: boolean; controller: AbortController } | null
  queue: Set<SerializedEntry<T>>
}

/** For content that grows: a hook never takes a read begun before it arrived, so same-path reads run one at a time, each for its own hook. */
export function createSerializedAntigravityReader<T>() {
  const paths = new Map<string, SerializedPathState<T>>()

  const settleQueued = (
    key: string,
    state: SerializedPathState<T>,
    entry: SerializedEntry<T>
  ): void => {
    if (entry.settled) {
      return
    }
    entry.settled = true
    state.queue.delete(entry)
    entry.cleanup()
    if (state.queue.size === 0 && state.active === null && paths.get(key) === state) {
      paths.delete(key)
    }
    entry.resolve(entry.fallback)
  }

  const startNext = (key: string, state: SerializedPathState<T>): void => {
    while (state.queue.size > 0) {
      const next = state.queue.values().next().value
      if (!next) {
        break
      }
      state.queue.delete(next)
      next.cleanup()
      const signal = next.options?.signal
      if (
        next.settled ||
        !next.wanted() ||
        signal?.aborted ||
        isAntigravityTranscriptPathStalled(next.path)
      ) {
        if (!next.settled) {
          next.settled = true
          next.resolve(next.fallback)
        }
        continue
      }
      const controller = new AbortController()
      const active = { abandoned: false, controller }
      state.active = active
      let startedRun = false
      const settle = (fn: () => void): void => {
        if (!next.settled) {
          next.settled = true
          fn()
        }
      }
      const onActiveAbort = (): void => {
        controller.abort()
        if (startedRun) {
          active.abandoned = true
          for (const queued of state.queue) {
            settleQueued(key, state, queued)
          }
        }
        settle(() => next.resolve(next.fallback))
      }
      signal?.addEventListener('abort', onActiveAbort, { once: true })
      withAntigravityTranscriptReadSlot(
        next.owner,
        next.wanted,
        () => {
          startedRun = true
          return next.run(next.wanted)
        },
        next.fallback,
        { ...next.options, path: next.path, signal: controller.signal }
      )
        .then(
          (value) => {
            signal?.removeEventListener('abort', onActiveAbort)
            settle(() => next.resolve(value))
          },
          (error) => {
            signal?.removeEventListener('abort', onActiveAbort)
            settle(() => next.reject(error))
          }
        )
        .finally(() => {
          if (state.active === active) {
            state.active = null
            startNext(key, state)
          }
        })
      return
    }
    if (state.active === null && state.queue.size === 0 && paths.get(key) === state) {
      paths.delete(key)
    }
  }

  return (
    key: string,
    owner: string | undefined,
    wanted: () => boolean,
    run: (keepReading: () => boolean) => Promise<T>,
    fallback: T,
    options?: AntigravityReadSlotOptions
  ): Promise<T> => {
    const signal = options?.signal
    const path = options?.path ?? key
    if (!wanted() || signal?.aborted || isAntigravityTranscriptPathStalled(path)) {
      return Promise.resolve(fallback)
    }
    let state = paths.get(key)
    if (state?.active?.abandoned) {
      return Promise.resolve(fallback)
    }
    if (!state) {
      state = { active: null, queue: new Set() }
      paths.set(key, state)
    }
    const targetState = state
    return new Promise<T>((resolve, reject) => {
      const entry: SerializedEntry<T> = {
        owner,
        path,
        wanted,
        options,
        run,
        fallback,
        resolve,
        reject,
        cleanup: () => {},
        settled: false
      }
      targetState.queue.add(entry)
      if (targetState.active === null) {
        startNext(key, targetState)
        return
      }
      const cancelQueued = (): void => settleQueued(key, targetState, entry)
      signal?.addEventListener('abort', cancelQueued, { once: true })
      const unregisterOwner = registerAntigravityQueuedAbortable(
        options?.state,
        owner,
        cancelQueued
      )
      entry.cleanup = () => {
        signal?.removeEventListener('abort', cancelQueued)
        unregisterOwner()
      }
    })
  }
}
