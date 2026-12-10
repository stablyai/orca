import { useSyncExternalStore } from 'react'
import { subscribeRuntimeHostConnectionState } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeHostConnectionState } from '../../../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'

// Cache `/clear` canonical root -> live session ID so Dock and TabBar stay linked across `/clear`.
const liveSessionByCanonicalRoot = new Map<string, string>()
const canonicalRootByLiveSession = new Map<string, string>()
const lineageListeners = new Set<() => void>()

export function recordSessionLineageAlias(canonicalRoot: string, liveSessionId: string): void {
  if (
    canonicalRootByLiveSession.get(liveSessionId) === canonicalRoot &&
    liveSessionByCanonicalRoot.get(canonicalRoot) === liveSessionId
  ) {
    return
  }
  canonicalRootByLiveSession.set(liveSessionId, canonicalRoot)
  liveSessionByCanonicalRoot.set(canonicalRoot, liveSessionId)
  for (const listener of lineageListeners) {
    listener()
  }
}

export function getCachedCanonicalSessionRoot(liveSessionId: string): string | undefined {
  return canonicalRootByLiveSession.get(liveSessionId)
}

export function resetSessionLineageAliasesForTests(): void {
  liveSessionByCanonicalRoot.clear()
  canonicalRootByLiveSession.clear()
}

function subscribeLineageAliases(listener: () => void): () => void {
  lineageListeners.add(listener)
  return () => lineageListeners.delete(listener)
}

/** Reactive lookup of the live chat session ID currently running `canonicalRoot`'s `/clear` lineage. */
export function useLiveSessionIdForParentRoot(
  canonicalRoot: string | undefined
): string | undefined {
  return useSyncExternalStore(
    subscribeLineageAliases,
    () => (canonicalRoot ? liveSessionByCanonicalRoot.get(canonicalRoot) : undefined),
    () => undefined
  )
}

export const LINEAGE_LOOKUP_BASE_RETRY_MS = 1_500
export const LINEAGE_LOOKUP_MAX_RETRY_MS = 30_000
const LINEAGE_LOOKUP_MAX_BACKOFF_EXP = 5

function nextBackoffDelayMs(attempt: number): number {
  return Math.min(
    LINEAGE_LOOKUP_MAX_RETRY_MS,
    LINEAGE_LOOKUP_BASE_RETRY_MS * 2 ** Math.min(attempt, LINEAGE_LOOKUP_MAX_BACKOFF_EXP)
  )
}

function isReachableRuntimeState(state: RuntimeHostConnectionState): boolean {
  return state === 'connected' || state === 'workspace-window-closed'
}

/** Run a lineage RPC lookup with capped backoff and immediate retry when a watched remote host reconnects. */
export function startLineageLookupLoop(args: {
  environmentIds?: Iterable<string>
  run: (isCancelled: () => boolean) => Promise<'done' | 'retry'>
}): () => void {
  let cancelled = false
  let inFlight = false
  let pendingImmediateRetry = false
  let attempt = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  const unsubscribes: (() => void)[] = []
  const isCancelled = (): boolean => cancelled
  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }
  const stopSubscriptions = (): void => {
    for (const unsubscribe of unsubscribes) {
      unsubscribe()
    }
    unsubscribes.length = 0
  }
  const scheduleRetry = (): void => {
    if (cancelled || retryTimer !== null) {
      return
    }
    const delay = nextBackoffDelayMs(attempt)
    attempt += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      trigger()
    }, delay)
  }
  const trigger = (): void => {
    if (cancelled) {
      return
    }
    if (inFlight) {
      pendingImmediateRetry = true
      return
    }
    clearRetryTimer()
    inFlight = true
    pendingImmediateRetry = false
    void args
      .run(isCancelled)
      .then(
        (outcome) => outcome,
        () => 'retry' as const
      )
      .then((outcome) => {
        inFlight = false
        if (cancelled) {
          return
        }
        if (outcome === 'done') {
          stopSubscriptions()
          return
        }
        if (pendingImmediateRetry) {
          pendingImmediateRetry = false
          attempt = 0
          trigger()
          return
        }
        scheduleRetry()
      })
  }
  for (const environmentId of new Set(args.environmentIds ?? [])) {
    let sawInitial = false
    let previousState: RuntimeHostConnectionState | null = null
    unsubscribes.push(
      subscribeRuntimeHostConnectionState(environmentId, (nextState) => {
        if (!sawInitial) {
          sawInitial = true
          previousState = nextState
          return
        }
        const becameReachable =
          isReachableRuntimeState(nextState) &&
          (previousState === null || !isReachableRuntimeState(previousState))
        previousState = nextState
        if (becameReachable) {
          attempt = 0
          clearRetryTimer()
          trigger()
        }
      })
    )
  }
  trigger()
  return () => {
    cancelled = true
    clearRetryTimer()
    stopSubscriptions()
  }
}
