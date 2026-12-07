import { useEffect, useEffectEvent, useRef } from 'react'
import { useOrcaWindowForegroundFocused } from '@/attention/use-orca-window-foreground-focused'
import { useAppStore } from '@/store/index'
import { projectViewRequestKey } from '@/store/github/cache/cache-identity'
import { inflightProjectViewRequests } from '@/store/github/requests/request-coordination'
import type { GitHubProjectSettings } from '../../../../../shared/github/projects/project-types'
import { githubProjectHost } from '../../../../../shared/github/projects/project-identity'
import type { ResolvedProjectSelection } from '../picker/project-picker-selection'
import { shouldRefetchProjectViewOnShow } from './project-view-focus-refetch'

type ActiveProject = NonNullable<GitHubProjectSettings['activeProject']>

/** Reread a cached project when Tasks opens it and when the window returns to the foreground. */
export function useProjectViewFocusRefetch(input: {
  activeProject: ActiveProject | null
  viewId: string | undefined
  sourceScope: string
  currentCacheKey: string | null
  currentAppliedOverride: string | undefined
  doFetch: (
    selection: ResolvedProjectSelection,
    force?: boolean,
    queryOverride?: string
  ) => Promise<void>
  fetchInFlightRef: { current: boolean }
  lastFetchAttemptAtRef: { current: number | null }
}): void {
  const {
    activeProject,
    viewId,
    sourceScope,
    currentCacheKey,
    currentAppliedOverride,
    doFetch,
    fetchInFlightRef,
    lastFetchAttemptAtRef
  } = input
  const shown = Boolean(activeProject && viewId && currentCacheKey)
  const foregroundFocused = useOrcaWindowForegroundFocused(shown)
  const foregroundFocusedRef = useRef(foregroundFocused)

  const refetchIfDue = useEffectEvent(() => {
    if (!activeProject || !viewId || !currentCacheKey) {
      return
    }
    const entry = useAppStore.getState().projectViewCache[currentCacheKey]
    // The empty-cache effect owns the first load. This path only refreshes a board we already show.
    if (!entry?.data) {
      return
    }
    const host = githubProjectHost(activeProject.host)
    const request = {
      owner: activeProject.owner,
      ownerType: activeProject.ownerType,
      projectNumber: activeProject.number,
      host,
      viewId,
      ...(currentAppliedOverride !== undefined ? { queryOverride: currentAppliedOverride } : {})
    }
    if (
      !shouldRefetchProjectViewOnShow({
        now: Date.now(),
        cacheFetchedAt: entry.fetchedAt,
        attemptAt: lastFetchAttemptAtRef.current,
        inFlight:
          fetchInFlightRef.current ||
          inflightProjectViewRequests.has(projectViewRequestKey(request, sourceScope))
      })
    ) {
      return
    }
    // Same forced read as the toolbar refresh, after the interval and in-flight checks above.
    void doFetch(
      {
        owner: request.owner,
        ownerType: request.ownerType,
        projectNumber: request.projectNumber,
        host,
        viewId
      },
      true,
      currentAppliedOverride
    )
  })

  // Tasks mounts this hook when the project view is opened, including a return from another page.
  useEffect(() => {
    if (!shown) {
      return
    }
    refetchIfDue()
  }, [currentCacheKey, shown])

  useEffect(() => {
    const becameForeground = foregroundFocused && !foregroundFocusedRef.current
    foregroundFocusedRef.current = foregroundFocused
    if (becameForeground) {
      refetchIfDue()
    }
  }, [foregroundFocused])
}
