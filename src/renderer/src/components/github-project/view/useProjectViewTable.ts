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
  githubProjectIdentityKey
} from '../../../../../shared/github/projects/project-identity'
import { projectViewErrorMessage } from '../auth-errors/project-view-error-copy'
import type { ResolvedProjectSelection } from '../picker/project-picker-selection'
import { listProjectViewsForRuntime } from '../picker/project-picker-runtime'
import { filterProjectTableRowsBySelectedRepos } from './project-row-filtering'
import { useProjectViewFocusRefetch } from './use-project-view-focus-refetch'
import {
  getNextVisibleProjectTableCache,
  getSelectedRepoFingerprint,
  getVisibleProjectTable,
  type CachedVisibleProjectTable
} from './project-visible-table-cache'
import { useRepoSlugIndex } from '@/lib/workspace/catalog/repo-slug-index'
import { appStoreActions } from '@/store/actions'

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
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<{ error: GitHubProjectViewError; totalCount?: number } | null>(
    null
  )
  const [viewListByProject, setViewListByProject] = useState<
    Record<string, GitHubProjectViewSummary[]>
  >({})
  const [appliedQueryByView, setAppliedQueryByView] = useState<Record<string, string>>({})
  const parentDroppedToastedRef = useRef<Set<string>>(new Set())
  const fetchRunIdRef = useRef(0)

  const doFetch = useCallback(
    async (
      selection: ResolvedProjectSelection,
      force = false,
      queryOverride?: string,
      options?: { background?: boolean }
    ) => {
      const runId = ++fetchRunIdRef.current
      const background = options?.background === true
      setLoading(true)
      // A background failure must leave an open board or item dialog mounted.
      if (!background) {
        setError(null)
      }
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
          { force, ...(background ? { background: true } : {}) }
        )
        if (!mountedRef.current || fetchRunIdRef.current !== runId) {
          return
        }
        if (!result.ok) {
          if (background) {
            toast.error(projectViewErrorMessage(result.error))
          } else {
            setError({ error: result.error, totalCount: result.totalCount })
          }
          return
        }
        if (background) {
          setError(null)
        }
      } finally {
        if (mountedRef.current && fetchRunIdRef.current === runId) {
          setLoading(false)
        }
      }
    },
    [fetchProjectViewTable, mountedRef, sourceTarget]
  )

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
  const table = useGitHubTaskProjectTable(
    currentCacheKey ? (projectViewCache[currentCacheKey]?.data ?? null) : null,
    sourceTarget
  )

  useEffect(() => {
    if (!activeProject || !viewId || !currentCacheKey || projectViewCache[currentCacheKey]?.data) {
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
  }, [activeProject, currentAppliedOverride, currentCacheKey, doFetch, projectViewCache, viewId])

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

  useProjectViewFocusRefetch({
    activeProject,
    viewId,
    sourceScope,
    currentCacheKey,
    currentAppliedOverride,
    doFetch
  })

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
