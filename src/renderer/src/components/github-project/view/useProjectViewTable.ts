import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useGitHubTaskProjectTable } from '@/lib/work-items/github/useGitHubTaskItems'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { projectViewCacheKey, projectViewSourceScope } from '@/store/github/cache/cache-identity'
import { WORK_ITEMS_CACHE_TTL } from '@/store/github/cache/cache-policy'
import type {
  GitHubProjectSettings,
  GitHubProjectViewSummary
} from '../../../../../shared/github/projects/project-types'
import type { GetProjectViewTableResult } from '../../../../../shared/github/projects/project-result-types'
import {
  githubProjectHost,
  githubProjectIdentityKey
} from '../../../../../shared/github/projects/project-identity'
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

type TabRequest = { queryOverride: string | undefined } & (
  | { status: 'loading' | 'ready' }
  | { status: 'failed'; failure: Extract<GetProjectViewTableResult, { ok: false }> }
)

export function useProjectViewTable(
  selectedRepoIds: ReadonlySet<string>,
  sourceTarget: RuntimeClientTarget
) {
  const settings = useAppStoreKey('settings')
  const activeProject = settings?.githubProjects?.activeProject ?? null
  const lastViewByProject = settings?.githubProjects?.lastViewByProject ?? {}
  const { lookupSlugMatches, ready: slugIndexReady } = useRepoSlugIndex()
  const mountedRef = useMountedRef()
  const sourceScope = projectViewSourceScope(sourceTarget)
  const [requests, setRequests] = useState<Record<string, TabRequest>>({})
  const [viewListByProject, setViewListByProject] = useState<
    Record<string, GitHubProjectViewSummary[]>
  >({})
  const parentDroppedToastedRef = useRef<Set<string>>(new Set())

  const projectIdentity = activeProject ? githubProjectIdentityKey(activeProject) : null
  const viewId = projectIdentity ? lastViewByProject[projectIdentity]?.viewId : undefined
  const currentProjectViewKey =
    projectIdentity && viewId ? `${sourceScope}:${projectIdentity}:${viewId}` : null
  const [calendarKey, setCalendarKey] = useState<string | null>(null)
  const calendarActive = calendarKey !== null && calendarKey === currentProjectViewKey
  const [selectionRevision, setSelectionRevision] = useState(0)
  const loadedSelection = useRef(selectionRevision)
  const loadedTab = useRef<string | null>(null)
  const tabKey = calendarActive ? `calendar:${currentProjectViewKey}` : currentProjectViewKey
  const request = tabKey ? requests[tabKey] : undefined
  const currentAppliedOverride = request?.queryOverride ?? (calendarActive ? '' : undefined)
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
  const cached = useAppStoreEntry('projectViewCache', currentCacheKey)
  const table = useGitHubTaskProjectTable(
    cached?.error && request?.status !== 'ready' ? null : (cached?.data ?? null),
    sourceTarget
  )
  const error =
    request?.status === 'failed'
      ? request.failure
      : !request && cached?.error
        ? { error: cached.error, totalCount: cached.totalCount }
        : null
  const needsFetch = !!currentCacheKey && !cached && !error && request?.status !== 'loading'
  const loading = needsFetch || request?.status === 'loading'

  const load = useCallback(
    async (query: string | undefined, force: boolean) => {
      if (!activeProject || !viewId || !tabKey) {
        return
      }
      const queryOverride = calendarActive ? (query ?? '') : query
      const pending: TabRequest = { status: 'loading', queryOverride }
      setRequests((previous) => ({ ...previous, [tabKey]: pending }))
      const result = await appStoreActions.fetchProjectViewTable(
        sourceTarget,
        {
          owner: activeProject.owner,
          ownerType: activeProject.ownerType,
          projectNumber: activeProject.number,
          host: githubProjectHost(activeProject.host),
          viewId,
          ...(queryOverride !== undefined ? { queryOverride } : {})
        },
        { force }
      )
      if (!mountedRef.current) {
        return
      }
      setRequests((previous) => {
        if (previous[tabKey] !== pending) {
          return previous
        }
        const next: TabRequest = result.ok
          ? { status: 'ready', queryOverride }
          : { status: 'failed', queryOverride, failure: result }
        return { ...previous, [tabKey]: next }
      })
    },
    [activeProject, calendarActive, mountedRef, sourceTarget, tabKey, viewId]
  )

  useEffect(() => {
    const picked = loadedSelection.current !== selectionRevision
    const activated = loadedTab.current !== tabKey
    loadedSelection.current = selectionRevision
    loadedTab.current = tabKey
    const stale =
      cached &&
      !cached.error &&
      (cached.fetchedAt === 0 ||
        (activated && Date.now() - cached.fetchedAt >= WORK_ITEMS_CACHE_TTL))
    if (
      needsFetch ||
      (request?.status !== 'loading' && (picked || (stale && request?.status !== 'failed')))
    ) {
      void load(currentAppliedOverride, picked)
    }
  }, [cached, currentAppliedOverride, load, needsFetch, request, selectionRevision, tabKey])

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

  async function switchView(nextViewId: string): Promise<void> {
    setCalendarKey(null)
    if (!activeProject || viewId === nextViewId) {
      return
    }
    const freshSettings = useAppStore.getState().settings
    const previous = freshSettings?.githubProjects ?? EMPTY_PROJECT_SETTINGS
    await appStoreActions.updateSettings({
      githubProjects: {
        ...previous,
        lastViewByProject: {
          ...previous.lastViewByProject,
          [githubProjectIdentityKey(activeProject)]: { viewId: nextViewId }
        }
      }
    })
  }

  return {
    sourceTarget,
    activeProject,
    sourceScope,
    calendarActive,
    showCalendar: () => setCalendarKey(currentProjectViewKey),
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
    tabKey,
    onSelectProject: () => {
      setCalendarKey(null)
      setSelectionRevision((revision) => revision + 1)
    },
    applyQuery: (query: string | undefined) => void load(query, true),
    refresh: () => void load(currentAppliedOverride, true),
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
