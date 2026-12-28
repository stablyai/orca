import { errorMessage } from '#shared/errors/error-message'
import type { TaskPageGroups } from '../task-page-groups'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { itsaplanIssueListCacheKey } from '@/store/slices/itsaplan/itsaplan-slice-contract'
import type {
  ItsaplanIssue,
  ItsaplanIssueListFilters,
  ItsaplanIssueListQuery,
  ItsaplanStateType
} from '#shared/itsaplan/itsaplan-types'
import { normalizeTaskSourceContext } from '#shared/work-items/task-source-context'
import { useTaskSearchDebouncedApply } from '../use-task-search-debounced-apply'
import { isItsaplanInvalidApiKeyError } from './task-page-itsaplan-load-error'

export const ITSAPLAN_DEFAULT_STATE_TYPES: readonly ItsaplanStateType[] = ['unstarted', 'started']
const EMPTY_ISSUES: ItsaplanIssue[] = []

export type ItsaplanAssigneeFilter = ItsaplanIssueListFilters['assignee']

export function getItsaplanInstanceName(appUrl: string | null | undefined): string | null {
  if (!appUrl) {
    return null
  }
  try {
    return new URL(appUrl).host
  } catch {
    return appUrl
  }
}

export function useTaskPageItsaplanListState(
  groups: Pick<TaskPageGroups, 'providerStatus' | 'repoScope' | 'sourceState' | 'sourceHosts'>
) {
  const { providerRuntimeContextKey } = groups.providerStatus
  const { primaryRepo } = groups.repoScope
  const { taskSource } = groups.sourceState
  const { accountBackedTaskSourceHostId, fallbackTaskSourceProjectId } = groups.sourceHosts
  const itsaplanStatus = useAppStoreKey('itsaplanStatus')
  const itsaplanStatusCurrent = useAppStoreKey(
    'itsaplanStatusContextKey',
    (contextKey) => contextKey === providerRuntimeContextKey
  )
  const itsaplanConnectionRevision = useAppStoreKey('itsaplanConnectionRevision')
  const refreshItsaplanStatus = appStoreActions.refreshItsaplanStatus
  const itsaplanProjects = useAppStoreKey('itsaplanProjects')
  const loadItsaplanProjects = appStoreActions.loadItsaplanProjects
  const loadItsaplanProjectMetadata = appStoreActions.loadItsaplanProjectMetadata
  const loadItsaplanIssues = appStoreActions.loadItsaplanIssues
  const itsaplanActive = taskSource === 'itsaplan'
  const [itsaplanStatusFailed, setItsaplanStatusFailed] = useState(false)
  const itsaplanStatusReady = itsaplanStatus !== null || itsaplanStatusFailed
  const itsaplanConnected = itsaplanStatus?.connected === true
  const itsaplanInstance = itsaplanStatus?.instance ?? null
  const itsaplanInstanceId = itsaplanInstance?.id ?? null
  const itsaplanInstanceName = getItsaplanInstanceName(itsaplanInstance?.appUrl)
  const [itsaplanConnectOpen, setItsaplanConnectOpen] = useState(false)
  const [newItsaplanIssueOpen, setNewItsaplanIssueOpen] = useState(false)

  useEffect(() => {
    if (!itsaplanActive || (itsaplanStatus !== null && itsaplanStatusCurrent)) {
      return
    }
    void refreshItsaplanStatus().catch(() => setItsaplanStatusFailed(true))
  }, [itsaplanActive, itsaplanStatus, itsaplanStatusCurrent, refreshItsaplanStatus])

  const [itsaplanProjectsError, setItsaplanProjectsError] = useState<string | null>(null)
  useEffect(() => {
    if (!itsaplanActive || !itsaplanConnected || itsaplanProjects !== null) {
      return
    }
    let cancelled = false
    setItsaplanProjectsError(null)
    void loadItsaplanProjects().catch((error: unknown) => {
      if (!cancelled) {
        setItsaplanProjectsError(errorMessage(error))
      }
    })
    return () => {
      cancelled = true
    }
  }, [
    itsaplanActive,
    itsaplanConnected,
    itsaplanConnectionRevision,
    itsaplanProjects,
    loadItsaplanProjects
  ])

  const [chosenItsaplanProjectRef, setChosenItsaplanProjectRef] = useState<string | null>(null)
  const repoDefaultProject = primaryRepo?.defaultItsaplanProject
  const repoDefaultProjectRef =
    repoDefaultProject && repoDefaultProject.instanceId === itsaplanInstanceId
      ? repoDefaultProject.projectRef
      : null
  const itsaplanProjectRef = useMemo(() => {
    const candidates = [chosenItsaplanProjectRef, repoDefaultProjectRef].filter(
      (ref): ref is string => Boolean(ref)
    )
    if (!itsaplanProjects) {
      return candidates[0] ?? null
    }
    return (
      candidates.find((ref) => itsaplanProjects.some((project) => project.ref === ref)) ??
      itsaplanProjects[0]?.ref ??
      null
    )
  }, [chosenItsaplanProjectRef, itsaplanProjects, repoDefaultProjectRef])
  const selectedItsaplanProject =
    itsaplanProjects?.find((project) => project.ref === itsaplanProjectRef) ?? null
  const itsaplanMetadata = useAppStoreKey('itsaplanProjectMetadata', (metadata) =>
    itsaplanProjectRef ? metadata[itsaplanProjectRef] : undefined
  )
  useEffect(() => {
    if (!itsaplanActive || !itsaplanConnected || !itsaplanProjectRef || itsaplanMetadata) {
      return
    }
    void loadItsaplanProjectMetadata(itsaplanProjectRef).catch(() => {
      console.warn("[TaskPage] Failed to load It's a Plan project metadata")
    })
  }, [
    itsaplanActive,
    itsaplanConnected,
    itsaplanConnectionRevision,
    itsaplanMetadata,
    itsaplanProjectRef,
    loadItsaplanProjectMetadata
  ])

  const [itsaplanStateTypes, setItsaplanStateTypes] = useState<readonly ItsaplanStateType[]>(
    ITSAPLAN_DEFAULT_STATE_TYPES
  )
  const [itsaplanAssignee, setItsaplanAssignee] = useState<ItsaplanAssigneeFilter>('me')
  const [itsaplanLabelIds, setItsaplanLabelIds] = useState<readonly number[]>([])
  const [itsaplanSearchInput, setItsaplanSearchInput] = useState('')
  const [appliedItsaplanSearch, setAppliedItsaplanSearch] = useState('')
  const applyItsaplanSearch = useCallback((value: string) => {
    setAppliedItsaplanSearch(value.trim())
  }, [])
  useTaskSearchDebouncedApply(itsaplanSearchInput, itsaplanActive, applyItsaplanSearch)

  // Label and member ids are per project, so any effective project change (a pick, a repo
  // switch or a reconnect) drops those filters before paint.
  // Two instances can share a project ref, so the instance is part of the identity.
  const filtersScope = `${itsaplanInstanceId ?? ''}::${itsaplanProjectRef ?? ''}`
  const [prevFiltersScope, setPrevFiltersScope] = useState(filtersScope)
  if (prevFiltersScope !== filtersScope) {
    setPrevFiltersScope(filtersScope)
    setItsaplanLabelIds([])
    setItsaplanAssignee((current) => (typeof current === 'object' ? 'me' : current))
  }
  const selectItsaplanProject = useCallback((projectRef: string) => {
    setChosenItsaplanProjectRef(projectRef)
  }, [])

  const itsaplanQuery = useMemo<ItsaplanIssueListQuery | null>(() => {
    if (!itsaplanProjectRef) {
      return null
    }
    return {
      projectRef: itsaplanProjectRef,
      filters: {
        ...(itsaplanStateTypes.length > 0 ? { stateTypes: [...itsaplanStateTypes] } : {}),
        ...(itsaplanAssignee ? { assignee: itsaplanAssignee } : {}),
        ...(itsaplanLabelIds.length > 0 ? { labelIds: [...itsaplanLabelIds] } : {})
      },
      ...(appliedItsaplanSearch ? { search: appliedItsaplanSearch } : {})
    }
  }, [
    appliedItsaplanSearch,
    itsaplanAssignee,
    itsaplanLabelIds,
    itsaplanProjectRef,
    itsaplanStateTypes
  ])
  const itsaplanQueryKey = itsaplanQuery ? itsaplanIssueListCacheKey(itsaplanQuery) : null
  const itsaplanListEntry = useAppStoreKey('itsaplanIssueLists', (lists) =>
    itsaplanQueryKey ? lists[itsaplanQueryKey] : undefined
  )
  const [itsaplanRequestError, setItsaplanRequestError] = useState<{
    key: string
    message: string
  } | null>(null)
  const runItsaplanListLoad = useCallback(
    (query: ItsaplanIssueListQuery, force: boolean, isCurrent: () => boolean) => {
      const key = itsaplanIssueListCacheKey(query)
      setItsaplanRequestError(null)
      void loadItsaplanIssues(query, force ? { force: true } : undefined).catch(
        (error: unknown) => {
          if (isCurrent()) {
            setItsaplanRequestError({ key, message: errorMessage(error) })
          }
        }
      )
    },
    [loadItsaplanIssues]
  )
  // An issue create or update marks cached lists stale; reload the visible one.
  const itsaplanListStale =
    itsaplanListEntry?.fetchedAt === 0 && !itsaplanListEntry.loading && !itsaplanListEntry.error
  useEffect(() => {
    if (!itsaplanActive || !itsaplanConnected || !itsaplanQuery) {
      return
    }
    let cancelled = false
    runItsaplanListLoad(itsaplanQuery, false, () => !cancelled)
    return () => {
      cancelled = true
    }
  }, [
    itsaplanActive,
    itsaplanConnected,
    itsaplanConnectionRevision,
    itsaplanListStale,
    itsaplanQuery,
    runItsaplanListLoad
  ])
  const refreshItsaplan = useCallback(() => {
    void refreshItsaplanStatus().catch(() => setItsaplanStatusFailed(true))
    setItsaplanProjectsError(null)
    void loadItsaplanProjects({ force: true }).catch((error: unknown) => {
      setItsaplanProjectsError(errorMessage(error))
    })
    // Columns, labels and members can change on the server, so Refresh rereads them too.
    if (itsaplanProjectRef) {
      void loadItsaplanProjectMetadata(itsaplanProjectRef, { force: true }).catch(() => {
        console.warn("[TaskPage] Failed to refresh It's a Plan project metadata")
      })
    }
    if (itsaplanQuery) {
      runItsaplanListLoad(itsaplanQuery, true, () => true)
    }
  }, [
    itsaplanProjectRef,
    itsaplanQuery,
    loadItsaplanProjectMetadata,
    loadItsaplanProjects,
    refreshItsaplanStatus,
    runItsaplanListLoad
  ])

  const itsaplanIssues = itsaplanListEntry?.issues ?? EMPTY_ISSUES
  const itsaplanRequestErrorMessage =
    itsaplanRequestError && itsaplanRequestError.key === itsaplanQueryKey
      ? itsaplanRequestError.message
      : null
  const itsaplanError =
    itsaplanListEntry?.error ?? itsaplanRequestErrorMessage ?? itsaplanProjectsError
  const itsaplanLoading =
    itsaplanListEntry?.loading ??
    (itsaplanQuery !== null ? !itsaplanError : itsaplanProjects === null && !itsaplanError)
  const itsaplanCredentialInvalid =
    Boolean(itsaplanStatus?.credentialError) || isItsaplanInvalidApiKeyError(itsaplanError)

  const itsaplanTaskSourceContext = useMemo(
    () =>
      normalizeTaskSourceContext({
        provider: 'itsaplan',
        projectId: fallbackTaskSourceProjectId,
        hostId: accountBackedTaskSourceHostId,
        providerIdentity: {
          provider: 'itsaplan',
          instanceId: itsaplanInstanceId,
          projectRef: itsaplanProjectRef
        },
        accountLabel: itsaplanInstanceName
      }),
    [
      accountBackedTaskSourceHostId,
      fallbackTaskSourceProjectId,
      itsaplanInstanceId,
      itsaplanInstanceName,
      itsaplanProjectRef
    ]
  )

  return {
    itsaplanStatus,
    itsaplanStatusReady,
    itsaplanConnected,
    itsaplanInstance,
    itsaplanInstanceName,
    itsaplanConnectOpen,
    setItsaplanConnectOpen,
    newItsaplanIssueOpen,
    setNewItsaplanIssueOpen,
    itsaplanProjects,
    itsaplanProjectRef,
    selectedItsaplanProject,
    selectItsaplanProject,
    itsaplanMetadata,
    itsaplanStateTypes,
    setItsaplanStateTypes,
    itsaplanAssignee,
    setItsaplanAssignee,
    itsaplanLabelIds,
    setItsaplanLabelIds,
    itsaplanSearchInput,
    setItsaplanSearchInput,
    appliedItsaplanSearch,
    setAppliedItsaplanSearch,
    itsaplanIssues,
    itsaplanLoading,
    itsaplanError,
    itsaplanCredentialInvalid,
    refreshItsaplan,
    itsaplanTaskSourceContext
  }
}
