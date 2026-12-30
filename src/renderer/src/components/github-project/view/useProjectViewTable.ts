import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useGitHubTaskProjectTable } from '@/lib/work-items/github/useGitHubTaskItems'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { projectViewCacheKey, projectViewSourceScope } from '@/store/github/cache/cache-identity'
import type {
  GitHubProjectSettings,
  GitHubProjectViewSummary
} from '../../../../../shared/github/projects/project-types'
import type {
  GetProjectViewTableResult,
  GitHubProjectViewError
} from '../../../../../shared/github/projects/project-result-types'
import {
  githubProjectHost,
  githubProjectIdentityKey,
  type GitHubProjectIdentity
} from '../../../../../shared/github/projects/project-identity'
import {
  hasCustomProjectViewOrder,
  orderProjectViews,
  sameProjectViewOrderRecord,
  withProjectViewOrderUpdate
} from '#shared/github/projects/project-view-order'
import type { ResolvedProjectSelection } from '../picker/project-picker-selection'
import { listProjectViewsForRuntime } from '../picker/project-picker-runtime'
import { filterProjectTableRowsBySelectedRepos } from './project-row-filtering'
import {
  getNextVisibleProjectTableCache,
  getSelectedRepoFingerprint,
  getVisibleProjectTable,
  type CachedVisibleProjectTable
} from './project-visible-table-cache'
import { useRepoSlugIndex } from '@/lib/workspace/catalog/repo-slug-index'
import { appStoreActions } from '@/store/actions'
import {
  createSerializedGitHubProjectSettingsWriter,
  omitViewOrderFromGitHubProjectSettings
} from './github-project-settings-write-queue'

export function projectViewQueryKey(
  sourceScope: string,
  project: GitHubProjectIdentity,
  viewId: string
): string {
  return `${sourceScope}:${githubProjectIdentityKey(project)}:${viewId}`
}

export function useProjectViewTable(
  selectedRepoIds: ReadonlySet<string>,
  sourceTarget: RuntimeClientTarget
) {
  const settings = useAppStoreKey('settings')
  const projectViewCache = useAppStoreKey('projectViewCache')
  const fetchProjectViewTable = appStoreActions.fetchProjectViewTable
  const activeProject = settings?.githubProjects?.activeProject ?? null
  const lastViewByProject = settings?.githubProjects?.lastViewByProject ?? {}
  const { lookupSlugMatches, ready: slugIndexReady } = useRepoSlugIndex()
  const mountedRef = useMountedRef()
  const sourceScope = projectViewSourceScope(sourceTarget)
  // Keyed by view: this hook stays mounted while the source host or view changes under a running fetch.
  const [loadingKey, setLoadingKey] = useState<string | null>(null)
  const [keyedError, setKeyedError] = useState<{
    key: string | null
    error: GitHubProjectViewError
    totalCount?: number
  } | null>(null)
  const [viewListByProject, setViewListByProject] = useState<
    Record<string, GitHubProjectViewSummary[]>
  >({})
  const [appliedQueryByView, setAppliedQueryByView] = useState<Record<string, string>>({})
  const parentDroppedToastedRef = useRef<Set<string>>(new Set())
  const fetchRunIdRef = useRef(0)

  const doFetch = useCallback(
    async (selection: ResolvedProjectSelection, force = false, queryOverride?: string) => {
      const runId = ++fetchRunIdRef.current
      const key = selection.viewId
        ? projectViewCacheKey(
            selection.ownerType,
            selection.owner,
            selection.projectNumber,
            selection.viewId,
            queryOverride,
            sourceScope,
            selection.host
          )
        : null
      setLoadingKey(key)
      setKeyedError(null)
      try {
        const result: GetProjectViewTableResult = await fetchProjectViewTable(
          sourceTarget,
          {
            owner: selection.owner,
            ownerType: selection.ownerType,
            projectNumber: selection.projectNumber,
            host: githubProjectHost(selection.host),
            ...(selection.viewId ? { viewId: selection.viewId } : {}),
            ...(queryOverride !== undefined ? { queryOverride } : {})
          },
          { force }
        )
        if (!mountedRef.current || fetchRunIdRef.current !== runId) {
          return
        }
        if (!result.ok) {
          setKeyedError({ key, error: result.error, totalCount: result.totalCount })
        }
      } finally {
        if (mountedRef.current && fetchRunIdRef.current === runId) {
          setLoadingKey(null)
        }
      }
    },
    [fetchProjectViewTable, mountedRef, sourceScope, sourceTarget]
  )

  const projectIdentity = activeProject ? githubProjectIdentityKey(activeProject) : null
  const viewId = projectIdentity ? lastViewByProject[projectIdentity]?.viewId : undefined
  const savedViewOrder = projectIdentity
    ? settings?.githubProjects?.viewOrderByProject?.[projectIdentity]
    : undefined
  const currentProjectViewKey =
    activeProject && viewId ? projectViewQueryKey(sourceScope, activeProject, viewId) : null
  const currentAppliedOverride = currentProjectViewKey
    ? appliedQueryByView[currentProjectViewKey]
    : undefined
  const currentCacheKey =
    activeProject && viewId
      ? projectViewCacheKey(
          activeProject.ownerType,
          activeProject.owner,
          activeProject.number,
          viewId,
          currentAppliedOverride,
          sourceScope,
          activeProject.host
        )
      : null
  const loading = currentCacheKey !== null && loadingKey === currentCacheKey
  const error = keyedError?.key === currentCacheKey ? keyedError : null
  const table = useGitHubTaskProjectTable(
    currentCacheKey ? (projectViewCache[currentCacheKey]?.data ?? null) : null,
    sourceTarget
  )

  // A failed load also writes to the cache, so depending on the cache itself would refetch forever.
  const hasCachedTable = Boolean(currentCacheKey && projectViewCache[currentCacheKey]?.data)
  useEffect(() => {
    if (!activeProject || !viewId || !currentCacheKey || hasCachedTable) {
      return
    }
    void doFetch(
      {
        owner: activeProject.owner,
        ownerType: activeProject.ownerType,
        projectNumber: activeProject.number,
        host: githubProjectHost(activeProject.host),
        viewId
      },
      false,
      currentAppliedOverride
    )
  }, [activeProject, currentAppliedOverride, currentCacheKey, doFetch, hasCachedTable, viewId])

  useEffect(() => {
    if (!activeProject) {
      return
    }
    const projectKey = `${sourceScope}:${githubProjectIdentityKey(activeProject)}`
    if (viewListByProject[projectKey]) {
      return
    }
    let cancelled = false
    // No wake: this also runs on a restored page with no click, so a stopped distro stays stopped.
    void listProjectViewsForRuntime(sourceTarget, {
      owner: activeProject.owner,
      ownerType: activeProject.ownerType,
      projectNumber: activeProject.number,
      host: githubProjectHost(activeProject.host)
    })
      .then((result) => {
        if (!cancelled && result.ok) {
          setViewListByProject((previous) => ({ ...previous, [projectKey]: result.views }))
        } else if (!cancelled && !result.ok) {
          console.warn('[project-view] listProjectViews failed:', result.error.message)
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          console.warn('[project-view] listProjectViews threw:', caught)
        }
      })
    return () => {
      cancelled = true
    }
  }, [activeProject, sourceTarget, sourceScope, viewListByProject])

  const selectedRepoFingerprint = useMemo(
    () => getSelectedRepoFingerprint(selectedRepoIds),
    [selectedRepoIds]
  )
  const filteredTable = useMemo(
    () =>
      table && slugIndexReady
        ? filterProjectTableRowsBySelectedRepos(
            table,
            lookupSlugMatches,
            slugIndexReady,
            selectedRepoIds,
            currentAppliedOverride
          )
        : null,
    [currentAppliedOverride, lookupSlugMatches, selectedRepoIds, slugIndexReady, table]
  )
  const lastFilteredTableRef = useRef<CachedVisibleProjectTable | null>(null)
  const nextVisibleTableCache = getNextVisibleProjectTableCache({
    currentCacheKey,
    selectedRepoFingerprint,
    sourceTable: table,
    slugIndexReady,
    filteredTable,
    previous: lastFilteredTableRef.current
  })
  useLayoutEffect(() => {
    lastFilteredTableRef.current = nextVisibleTableCache
  }, [nextVisibleTableCache])
  const visibleTable = getVisibleProjectTable({
    currentCacheKey,
    selectedRepoFingerprint,
    slugIndexReady,
    filteredTable,
    cachedTable: nextVisibleTableCache
  })

  useEffect(() => {
    if (
      !table?.parentFieldDropped ||
      !currentCacheKey ||
      parentDroppedToastedRef.current.has(currentCacheKey)
    ) {
      return
    }
    parentDroppedToastedRef.current.add(currentCacheKey)
    toast.message(
      translate(
        'auto.components.github.project.ProjectViewWrapper.22df63c393',
        'Sub-issue data is unavailable for your token.'
      )
    )
  }, [currentCacheKey, table])

  const switchView = useCallback(
    async (nextViewId: string) => {
      if (!activeProject || viewId === nextViewId) {
        return
      }
      const projectKey = githubProjectIdentityKey(activeProject)
      await githubProjectSettingsWriter.enqueue((previous) => ({
        ...omitViewOrderFromGitHubProjectSettings(previous),
        lastViewByProject: {
          ...previous.lastViewByProject,
          [projectKey]: { viewId: nextViewId }
        }
      }))
      await doFetch(
        {
          owner: activeProject.owner,
          ownerType: activeProject.ownerType,
          projectNumber: activeProject.number,
          host: githubProjectHost(activeProject.host),
          viewId: nextViewId
        },
        false,
        appliedQueryByView[projectViewQueryKey(sourceScope, activeProject, nextViewId)]
      )
    },
    [activeProject, appliedQueryByView, doFetch, sourceScope, viewId]
  )

  const projectViewsCacheKey = activeProject
    ? `${sourceScope}:${githubProjectIdentityKey(activeProject)}`
    : null
  const apiViews = useMemo(
    () =>
      projectViewsCacheKey ? (viewListByProject[projectViewsCacheKey] ?? EMPTY_VIEWS) : EMPTY_VIEWS,
    [projectViewsCacheKey, viewListByProject]
  )
  const { views, hasCustomViewOrder, reorderViews, resetViewOrder } = useProjectViewOrder(
    activeProject,
    apiViews,
    savedViewOrder
  )

  return {
    sourceTarget,
    activeProject,
    sourceScope,
    viewId,
    currentProjectViewKey,
    currentCacheKey,
    currentAppliedOverride,
    table,
    visibleTable,
    loading,
    error,
    views,
    hasCustomViewOrder,
    appliedQueryByView,
    setAppliedQueryByView,
    doFetch,
    switchView,
    reorderViews,
    resetViewOrder
  }
}

function useProjectViewOrder(
  activeProject: GitHubProjectIdentity | null,
  apiViews: readonly GitHubProjectViewSummary[],
  savedViewOrder: readonly string[] | undefined
) {
  const views = useMemo(
    () => orderProjectViews(apiViews, savedViewOrder),
    [apiViews, savedViewOrder]
  )
  const hasCustomViewOrder = useMemo(
    () => hasCustomProjectViewOrder(apiViews, savedViewOrder),
    [apiViews, savedViewOrder]
  )

  const updateViewOrder = useCallback(
    async (nextOrderedViewIds: readonly string[] | null) => {
      if (!activeProject) {
        return
      }
      const projectKey = githubProjectIdentityKey(activeProject)
      await githubProjectSettingsWriter.enqueue((previous) => {
        const nextViewOrderByProject = withProjectViewOrderUpdate(
          previous.viewOrderByProject,
          projectKey,
          nextOrderedViewIds,
          apiViews
        )
        if (sameProjectViewOrderRecord(previous.viewOrderByProject, nextViewOrderByProject)) {
          return null
        }
        return {
          ...previous,
          viewOrderByProject: nextViewOrderByProject
        }
      })
    },
    [activeProject, apiViews]
  )

  const reorderViews = useCallback(
    (nextOrderedViewIds: readonly string[]) => updateViewOrder(nextOrderedViewIds),
    [updateViewOrder]
  )

  const resetViewOrder = useCallback(() => updateViewOrder(null), [updateViewOrder])

  return { views, hasCustomViewOrder, reorderViews, resetViewOrder }
}

const EMPTY_VIEWS: GitHubProjectViewSummary[] = []

const EMPTY_PROJECT_SETTINGS: GitHubProjectSettings = {
  pinned: [],
  recent: [],
  lastViewByProject: {},
  viewOrderByProject: {},
  activeProject: null
}

const githubProjectSettingsWriter = createSerializedGitHubProjectSettingsWriter({
  readCurrent: () => useAppStore.getState().settings?.githubProjects ?? EMPTY_PROJECT_SETTINGS,
  writeSettings: (next) => appStoreActions.updateSettings({ githubProjects: next })
})

export type ProjectViewTableState = ReturnType<typeof useProjectViewTable>
