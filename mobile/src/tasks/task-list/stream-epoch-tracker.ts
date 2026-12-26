import type { QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef } from 'react'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { GitLabView } from '../mobile-tasks-view-state-types'

export type StreamEpochTracker = {
  all: number
  byProvider: Partial<Record<TaskProvider, number>>
  byGitLabView: Partial<Record<GitLabView, number>>
  byQueryHash: Record<string, number>
  activeReadsByQueryHash: Record<string, number>
}

export function createStreamEpochTracker(): StreamEpochTracker {
  return { all: 0, byProvider: {}, byGitLabView: {}, byQueryHash: {}, activeReadsByQueryHash: {} }
}

export function readStreamEpoch(
  tracker: StreamEpochTracker,
  provider: TaskProvider,
  gitlabView?: GitLabView,
  queryHash?: string
): number {
  return (
    tracker.all +
    (tracker.byProvider[provider] ?? 0) +
    (provider === 'gitlab' && gitlabView ? (tracker.byGitLabView[gitlabView] ?? 0) : 0) +
    (queryHash ? (tracker.byQueryHash[queryHash] ?? 0) : 0)
  )
}

export function bumpStreamEpoch(
  tracker: StreamEpochTracker,
  target: {
    provider?: TaskProvider
    gitlabView?: GitLabView
    queryHashes?: ReadonlySet<string>
    shouldTrackQueryHash?: (queryHash: string) => boolean
  }
): void {
  if (target.queryHashes) {
    for (const hash of target.queryHashes) {
      if (
        target.shouldTrackQueryHash &&
        !target.shouldTrackQueryHash(hash) &&
        (tracker.activeReadsByQueryHash[hash] ?? 0) === 0
      ) {
        continue
      }
      tracker.byQueryHash[hash] = (tracker.byQueryHash[hash] ?? 0) + 1
    }
  } else if (target.provider === 'gitlab' && target.gitlabView) {
    tracker.byGitLabView[target.gitlabView] = (tracker.byGitLabView[target.gitlabView] ?? 0) + 1
  } else if (target.provider) {
    tracker.byProvider[target.provider] = (tracker.byProvider[target.provider] ?? 0) + 1
  } else {
    tracker.all += 1
  }
}

export function retainStreamEpoch(tracker: StreamEpochTracker, queryHash: string): void {
  tracker.activeReadsByQueryHash[queryHash] = (tracker.activeReadsByQueryHash[queryHash] ?? 0) + 1
}

export function releaseStreamEpoch(
  tracker: StreamEpochTracker,
  queryHash: string,
  isCached: boolean
): void {
  const next = (tracker.activeReadsByQueryHash[queryHash] ?? 0) - 1
  if (next > 0) {
    tracker.activeReadsByQueryHash[queryHash] = next
    return
  }
  delete tracker.activeReadsByQueryHash[queryHash]
  if (!isCached) {
    delete tracker.byQueryHash[queryHash]
  }
}

export function pruneStreamEpoch(tracker: StreamEpochTracker, queryHash: string): void {
  if ((tracker.activeReadsByQueryHash[queryHash] ?? 0) === 0) {
    delete tracker.byQueryHash[queryHash]
  }
}

export function pruneDetachedStreamEpochs(
  tracker: StreamEpochTracker,
  isCached: (queryHash: string) => boolean
): void {
  for (const hash of Object.keys(tracker.byQueryHash)) {
    if (!isCached(hash) && (tracker.activeReadsByQueryHash[hash] ?? 0) === 0) {
      delete tracker.byQueryHash[hash]
    }
  }
}

export function useStreamEpochTracker(queryClient: QueryClient) {
  const epochRef = useRef(createStreamEpochTracker())
  useEffect(() => {
    const cache = queryClient.getQueryCache()
    pruneDetachedStreamEpochs(epochRef.current, (hash) => Boolean(cache.get(hash)))
    return cache.subscribe((event) => {
      if (event.type === 'removed') {
        pruneStreamEpoch(epochRef.current, event.query.queryHash)
      }
    })
  }, [queryClient])

  const getStreamInvalidationEpoch = useCallback(
    (provider: TaskProvider, gitlabView?: GitLabView, queryHash?: string): number =>
      readStreamEpoch(epochRef.current, provider, gitlabView, queryHash),
    []
  )

  const bumpInvalidationEpoch = useCallback(
    (target: {
      provider?: TaskProvider
      gitlabView?: GitLabView
      queryHashes?: ReadonlySet<string>
    }) => {
      bumpStreamEpoch(epochRef.current, {
        ...target,
        shouldTrackQueryHash: (hash) => Boolean(queryClient.getQueryCache().get(hash))
      })
    },
    [queryClient]
  )

  const retainStreamEpochRead = useCallback(
    (queryHash: string): (() => void) => {
      retainStreamEpoch(epochRef.current, queryHash)
      let released = false
      return () => {
        if (released) {
          return
        }
        released = true
        releaseStreamEpoch(
          epochRef.current,
          queryHash,
          Boolean(queryClient.getQueryCache().get(queryHash))
        )
      }
    },
    [queryClient]
  )

  return { getStreamInvalidationEpoch, bumpInvalidationEpoch, retainStreamEpochRead }
}
