import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useLatestHandler } from '@/lib/use-latest-handler'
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
  githubProjectIdentityKey
} from '../../../../../shared/github/projects/project-identity'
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

type ProjectViewErrorState = {
  key: string | null
  error: GitHubProjectViewError
  totalCount?: number
}

function resolveTargetCacheKey(
  selection: ResolvedProjectSelection,
  sourceScope: string,
  fallbackCacheKey: string | null,
  queryOverride?: string
): string | null {
  return selection.viewId
    ? projectViewCacheKey(
        selection.ownerType,
        selection.owner,
        selection.projectNumber,
        selection.viewId,
        queryOverride,
        sourceScope,
        selection.host
      )
    : fallbackCacheKey
}

async function runProjectViewTableFetch(args: {
  sourceTarget: RuntimeClientTarget
  currentCacheKey: string | null
  selection: ResolvedProjectSelection
  force: boolean
  queryOverride?: string
  fetchProjectViewTable: (typeof appStoreActions)['fetchProjectViewTable']
  mountedRef: { current: boolean }
  fetchRunIdRef: { current: number }
  inFlightCacheKeyRef: { current: string | null }
  setLoadingKey: (key: string | null) => void
  setErrorState: (
    updater:
      | ProjectViewErrorState
      | null
      | ((previous: ProjectViewErrorState | null) => ProjectViewErrorState | null)
  ) => void
}): Promise<void> {
  const sourceScope = projectViewSourceScope(args.sourceTarget)
  const targetCacheKey = resolveTargetCacheKey(
    args.selection,
    sourceScope,
    args.currentCacheKey,
    args.queryOverride
  )
  const runId = ++args.fetchRunIdRef.current
  args.inFlightCacheKeyRef.current = targetCacheKey
  args.setLoadingKey(targetCacheKey)
  args.setErrorState((previous) => (previous?.key === targetCacheKey ? null : previous))
  try {
    const result: GetProjectViewTableResult = await args.fetchProjectViewTable(
      args.sourceTarget,
      {
        owner: args.selection.owner,
        ownerType: args.selection.ownerType,
        projectNumber: args.selection.projectNumber,
        host: githubProjectHost(args.selection.host),
        ...(args.selection.viewId ? { viewId: args.selection.viewId } : {}),
        ...(args.queryOverride !== undefined ? { queryOverride: args.queryOverride } : {})
      },
      { force: args.force }
    )
    if (!args.mountedRef.current || args.fetchRunIdRef.current !== runId) {
      return
    }
    if (!result.ok) {
      args.setErrorState({
        key: targetCacheKey,
        error: result.error,
        totalCount: result.totalCount
      })
    }
  } finally {
    if (args.mountedRef.current && args.fetchRunIdRef.current === runId) {
      args.inFlightCacheKeyRef.current = null
      args.setLoadingKey(null)
    }
  }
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
  const [loadingKey, setLoadingKey] = useState<string | null>(null)
  const [errorState, setErrorState] = useState<ProjectViewErrorState | null>(null)
  const [viewListByProject, setViewListByProject] = useState<
    Record<string, GitHubProjectViewSummary[]>
  >({})
  const [appliedQueryByView, setAppliedQueryByView] = useState<Record<string, string>>({})
  const parentDroppedToastedRef = useRef<Set<string>>(new Set())
  const fetchRunIdRef = useRef(0)
  const inFlightCacheKeyRef = useRef<string | null>(null)

  const projectIdentity = activeProject ? githubProjectIdentityKey(activeProject) : null
  const viewId = projectIdentity ? lastViewByProject[projectIdentity]?.viewId : undefined
  const currentProjectViewKey =
    projectIdentity && viewId ? `${sourceScope}:${projectIdentity}:${viewId}` : null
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

  const doFetch = useLatestHandler(
    async (selection: ResolvedProjectSelection, force?: boolean, queryOverride?: string) => {
      await runProjectViewTableFetch({
        sourceTarget,
        currentCacheKey,
        selection,
        force: force ?? false,
        queryOverride,
        fetchProjectViewTable,
        mountedRef,
        fetchRunIdRef,
        inFlightCacheKeyRef,
        setLoadingKey,
        setErrorState
      })
    }
  )

  const loading = loadingKey !== null && loadingKey === currentCacheKey
  const error =
    errorState && errorState.key === currentCacheKey
      ? { error: errorState.error, totalCount: errorState.totalCount }
      : null

  // Invalidate any in-flight fetch from a previous host/view so it cannot settle over this view.
  useEffect(() => {
    if (inFlightCacheKeyRef.current !== null && inFlightCacheKeyRef.current !== currentCacheKey) {
      fetchRunIdRef.current += 1
      inFlightCacheKeyRef.current = null
    }
  }, [currentCacheKey])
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
            selectedRepoIds
          )
        : null,
    [lookupSlugMatches, selectedRepoIds, slugIndexReady, table]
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
      const freshSettings = useAppStore.getState().settings
      const previous = freshSettings?.githubProjects ?? EMPTY_PROJECT_SETTINGS
      await useAppStore.getState().updateSettings({
        githubProjects: {
          ...previous,
          lastViewByProject: {
            ...previous.lastViewByProject,
            [githubProjectIdentityKey(activeProject)]: { viewId: nextViewId }
          }
        }
      })
      await doFetch({
        owner: activeProject.owner,
        ownerType: activeProject.ownerType,
        projectNumber: activeProject.number,
        host: githubProjectHost(activeProject.host),
        viewId: nextViewId
      })
    },
    [activeProject, doFetch, viewId]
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
    views: activeProject
      ? (viewListByProject[`${sourceScope}:${githubProjectIdentityKey(activeProject)}`] ?? [])
      : [],
    appliedQueryByView,
    setAppliedQueryByView,
    doFetch,
    switchView
  }
}

const EMPTY_PROJECT_SETTINGS: GitHubProjectSettings = {
  pinned: [],
  recent: [],
  lastViewByProject: {},
  activeProject: null
}

export type ProjectViewTableState = ReturnType<typeof useProjectViewTable>
