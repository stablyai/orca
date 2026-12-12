import { useEffect, useEffectEvent, useRef } from 'react'
import { useOrcaWindowForegroundFocused } from '@/attention/use-orca-window-foreground-focused'
import { useAppStore } from '@/store/index'
import { projectViewRequestKey } from '@/store/github/cache/cache-identity'
import {
  projectViewBackgroundRefetchBlocked,
  projectViewRefetchCacheTime
} from '@/store/github/projects/project-view-show-refetch'
import type { GitHubProjectSettings } from '../../../../../shared/github/projects/project-types'
import { githubProjectHost } from '../../../../../shared/github/projects/project-identity'
import type { ResolvedProjectSelection } from '../picker/project-picker-selection'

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
    queryOverride?: string,
    options?: { background?: boolean }
  ) => Promise<void>
}): void {
  const { activeProject, viewId, sourceScope, currentCacheKey, currentAppliedOverride, doFetch } =
    input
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
    const requestKey = projectViewRequestKey(
      {
        owner: activeProject.owner,
        ownerType: activeProject.ownerType,
        projectNumber: activeProject.number,
        host,
        viewId,
        ...(currentAppliedOverride !== undefined ? { queryOverride: currentAppliedOverride } : {})
      },
      sourceScope
    )
    if (
      projectViewBackgroundRefetchBlocked(
        requestKey,
        Date.now(),
        projectViewRefetchCacheTime(entry)
      )
    ) {
      return
    }
    void doFetch(
      {
        owner: activeProject.owner,
        ownerType: activeProject.ownerType,
        projectNumber: activeProject.number,
        host,
        viewId
      },
      true,
      currentAppliedOverride,
      { background: true }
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
