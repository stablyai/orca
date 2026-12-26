import type { TaskPageGroups } from '../task-page-groups'
import { useTaskPageJiraQuickFilters } from './filters/use-task-page-jira-quick-filters'
import type { JiraStatusCatalogItem } from './filters/task-page-jira-status-catalog'
import { useTaskPageJiraSavedFilters } from './filters/use-task-page-jira-saved-filters'
import { useTaskPageJiraFavouriteFilters } from './filters/use-task-page-jira-favourite-filters'
import type { JiraFavouriteFilter } from '../../../../../shared/jira/jira-favourite-filters'
import type { JiraSavedFilter } from '../../../../../shared/jira/jira-saved-filters'
import { useState, useMemo, useEffect, useCallback, type SetStateAction } from 'react'
import type {
  JiraIssue,
  JiraProjectStatusOrder,
  JiraPriority
} from '../../../../../shared/jira/jira-types'
import type { TaskPageJiraLoadError } from '@/components/task-page/jira/listing/task-page-jira-load-state'
import type { JiraJqlRejection } from '../../../../../shared/jira/jira-issue-input-search'
import type { JiraPresetId } from '@/components/task-page/task-page-localized-options'
import type {
  JiraIssueSortColumn,
  JiraIssueSortDirection,
  JiraPrioritiesBySite
} from './listing/jira-issue-sorter'
import { jiraListPrioritiesForTarget } from '@/runtime/jira/runtime-jira-detail-client'
import { loadJiraCurrentSprint, saveJiraCurrentSprint } from './listing/jira-current-sprint-storage'
import { loadJiraLinkedView, saveJiraLinkedView } from './listing/jira-linked-view-storage'
import {
  loadJiraViewMode,
  saveJiraViewMode,
  type JiraViewMode
} from './listing/jira-view-mode-storage'
import {
  fallbackJiraSortColumn,
  loadJiraListColumnIds,
  saveJiraListColumnIds,
  visibleJiraListColumns,
  type JiraListColumnId
} from './listing/jira-list-columns'
import {
  ipcOrRuntimeTargetForHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import { useEnvironmentRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { getTaskSourceCacheScope } from '../../../../../shared/work-items/task-source-context'
const EMPTY_JIRA_PRIORITIES: JiraPrioritiesBySite = new Map()

export function useTaskPageJiraListState(
  groups: Pick<
    TaskPageGroups,
    'providerStatus' | 'accountScope' | 'sourceState' | 'sourceHosts' | 'resumeState'
  >
) {
  const { jiraConnected } = groups.providerStatus
  const { selectedJiraSiteId } = groups.accountScope
  const { taskSource } = groups.sourceState
  const { jiraTaskSourceContext, accountBackedTaskSourceHostId } = groups.sourceHosts
  const owner = useMemo(
    () =>
      ipcOrRuntimeTargetForHostId(jiraTaskSourceContext?.hostId ?? accountBackedTaskSourceHostId),
    [accountBackedTaskSourceHostId, jiraTaskSourceContext]
  )
  const [jiraIssues, setJiraIssues] = useState<JiraIssue[]>([])
  const [jiraLoading, setJiraLoading] = useState(false)
  const [jiraError, setJiraError] = useState<TaskPageJiraLoadError | null>(null)
  const [jiraErrorDetailsOpen, setJiraErrorDetailsOpen] = useState(false)
  const [jiraJqlRejection, setJiraJqlRejection] = useState<JiraJqlRejection | null>(null)
  const [jiraSearchInput, setRawJiraSearchInput] = useState('')
  const [appliedJiraSearch, setAppliedJiraSearch] = useState('')
  const [jiraHasWorkspace, setJiraLinkedView] = useState(loadJiraLinkedView)
  const setJiraHasWorkspace = useCallback((enabled: boolean) => {
    setJiraLinkedView(enabled)
    saveJiraLinkedView(enabled)
  }, [])
  const favourites = useTaskPageJiraFavouriteFilters(groups)
  const { clearJiraFavouriteFilter } = favourites
  const setJiraSearchInput = useCallback(
    (value: SetStateAction<string>) => {
      clearJiraFavouriteFilter()
      setRawJiraSearchInput(value)
    },
    [clearJiraFavouriteFilter]
  )
  const setSavedFilterQuery = useCallback(
    (jql: string) => {
      setJiraSearchInput(jql)
      setAppliedJiraSearch(jql)
    },
    [setJiraSearchInput]
  )
  const savedFilters = useTaskPageJiraSavedFilters(groups, setSavedFilterQuery)
  const applyJiraSavedFilter = (filter: JiraSavedFilter) => {
    clearJiraFavouriteFilter()
    return savedFilters.applyJiraSavedFilter(filter)
  }
  const applyJiraFavouriteFilter = (filter: JiraFavouriteFilter) =>
    favourites.applyJiraFavouriteFilter(filter, savedFilters.clearJiraSavedFilterSelection, () => {
      setRawJiraSearchInput('')
      setAppliedJiraSearch('')
      setJiraHasWorkspace(false)
    })
  const quickFilters = useTaskPageJiraQuickFilters(groups)
  const [jiraStatusCatalog, setJiraStatusCatalog] = useState<{
    scopeKey: string
    items: JiraStatusCatalogItem[]
  } | null>(null)
  const [activeJiraPreset, setActiveJiraPreset] = useState<JiraPresetId>('assigned')
  const [jiraViewMode, setJiraViewModeState] = useState<JiraViewMode>(loadJiraViewMode)
  const setJiraViewMode = useCallback((mode: JiraViewMode) => {
    setJiraViewModeState(mode)
    saveJiraViewMode(mode)
  }, [])
  const [jiraCurrentSprint, setJiraCurrentSprintState] = useState(loadJiraCurrentSprint)
  const setJiraCurrentSprint = useCallback((enabled: boolean) => {
    setJiraCurrentSprintState(enabled)
    saveJiraCurrentSprint(enabled)
  }, [])
  const [jiraRefreshNonce, setJiraRefreshNonce] = useState(0)
  const [jiraProjectStatusOrder, setJiraProjectStatusOrder] = useState<{
    order: JiraProjectStatusOrder
    scopeKey: string
  } | null>(null)
  const [jiraColumnIds, setJiraColumnIds] =
    useState<ReadonlySet<JiraListColumnId>>(loadJiraListColumnIds)
  const jiraColumns = useMemo(() => visibleJiraListColumns(jiraColumnIds), [jiraColumnIds])
  const [jiraOrderBy, setJiraOrderBy] = useState<JiraIssueSortColumn>(() =>
    fallbackJiraSortColumn(jiraColumnIds)
  )
  const [jiraOrderDirection, setJiraOrderDirection] = useState<JiraIssueSortDirection>(() =>
    jiraOrderBy === 'updated' ? 'desc' : 'asc'
  )
  const [prioritySnapshot, setPrioritySnapshot] = useState<{
    scopeKey: string
    priorities: JiraPrioritiesBySite
  } | null>(null)
  const toggleJiraColumn = useCallback(
    (column: JiraListColumnId) => {
      if (column === 'key' || column === 'title') {
        return
      }
      const next = new Set(jiraColumnIds)
      if (next.has(column)) {
        next.delete(column)
      } else {
        next.add(column)
      }
      if (!next.has(jiraOrderBy)) {
        const fallback = fallbackJiraSortColumn(next)
        setJiraOrderBy(fallback)
        setJiraOrderDirection(fallback === 'updated' ? 'desc' : 'asc')
      }
      saveJiraListColumnIds(next)
      setJiraColumnIds(next)
    },
    [jiraColumnIds, jiraOrderBy]
  )
  const jiraPrioritySiteIdsKey = useMemo(() => {
    const siteIds =
      selectedJiraSiteId && selectedJiraSiteId !== 'all'
        ? [selectedJiraSiteId]
        : jiraIssues.flatMap((issue) => (issue.siteId ? [issue.siteId] : []))
    // Why: result refreshes replace the issue array; depend on the represented sites, not identity.
    return JSON.stringify([...new Set(siteIds)].sort())
  }, [jiraIssues, selectedJiraSiteId])
  const ownerContextKey = useEnvironmentRuntimeContextKey(
    owner ? runtimeTargetEnvironmentId(owner) : null
  )
  const priorityScopeKey = JSON.stringify([
    owner ? ownerContextKey : null,
    jiraTaskSourceContext ? getTaskSourceCacheScope(jiraTaskSourceContext) : null,
    jiraPrioritySiteIdsKey
  ])
  const prioritiesEnabled = taskSource === 'jira' && jiraConnected && jiraOrderBy === 'priority'
  const jiraPrioritiesBySite: JiraPrioritiesBySite =
    prioritiesEnabled && owner && prioritySnapshot?.scopeKey === priorityScopeKey
      ? prioritySnapshot.priorities
      : EMPTY_JIRA_PRIORITIES
  useEffect(() => {
    if (!prioritiesEnabled || !owner) {
      return
    }
    let cancelled = false
    const decodedSiteIds: unknown = JSON.parse(jiraPrioritySiteIdsKey)
    const jiraPrioritySiteIds = Array.isArray(decodedSiteIds)
      ? decodedSiteIds.filter((siteId): siteId is string => typeof siteId === 'string')
      : []
    void Promise.all(
      jiraPrioritySiteIds.map(async (siteId) => {
        try {
          return [siteId, await jiraListPrioritiesForTarget(owner, siteId)] as const
        } catch {
          return [siteId, [] as JiraPriority[]] as const
        }
      })
    ).then((prioritiesBySite) => {
      if (!cancelled) {
        setPrioritySnapshot({ scopeKey: priorityScopeKey, priorities: new Map(prioritiesBySite) })
      }
    })
    return () => {
      cancelled = true
    }
  }, [prioritiesEnabled, jiraPrioritySiteIdsKey, priorityScopeKey, owner])
  const handleJiraSort = useCallback(
    (column: JiraIssueSortColumn) => {
      if (jiraOrderBy === column) {
        setJiraOrderDirection((prevDir) => (prevDir === 'asc' ? 'desc' : 'asc'))
      } else {
        setJiraOrderBy(column)
        setJiraOrderDirection(column === 'updated' || column === 'status' ? 'desc' : 'asc')
      }
    },
    [jiraOrderBy]
  )
  return {
    jiraSavedFilterState: { ...savedFilters, applyJiraSavedFilter },
    jiraFavouriteState: { ...favourites, applyJiraFavouriteFilter },
    jiraQuickFilterState: { ...quickFilters, jiraStatusCatalog, setJiraStatusCatalog },
    jiraSearch: {
      jiraHasWorkspace,
      setJiraHasWorkspace,
      jiraSearchInput,
      setJiraSearchInput,
      appliedJiraSearch,
      setAppliedJiraSearch,
      activeJiraPreset,
      setActiveJiraPreset,
      jiraCurrentSprint,
      setJiraCurrentSprint
    },
    jiraView: {
      jiraViewMode,
      setJiraViewMode,
      jiraOrderBy,
      jiraOrderDirection,
      jiraPrioritiesBySite,
      handleJiraSort,
      jiraColumnIds,
      jiraColumns,
      toggleJiraColumn,
      jiraProjectStatusOrder,
      setJiraProjectStatusOrder
    },
    jiraLoad: {
      jiraIssues,
      setJiraIssues,
      jiraLoading,
      setJiraLoading,
      jiraError,
      setJiraError,
      jiraErrorDetailsOpen,
      setJiraErrorDetailsOpen,
      jiraJqlRejection,
      setJiraJqlRejection,
      jiraRefreshNonce,
      setJiraRefreshNonce
    }
  }
}
