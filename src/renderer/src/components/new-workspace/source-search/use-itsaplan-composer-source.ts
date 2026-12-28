import { useEffect, useMemo, useState } from 'react'
import { createItsaplanClientForTarget } from '@/runtime/itsaplan/runtime-itsaplan-client'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import type {
  ItsaplanIssue,
  ItsaplanIssueListQuery,
  ItsaplanProject
} from '../../../../../shared/itsaplan/itsaplan-types'
import { isSmartWorkspaceSourceQueryWithinLimit } from '../../../../../shared/new-workspace/smart-workspace-source-query'
import type { SmartNameMode } from '../../../../../shared/new-workspace/smart-workspace-source-results'
import {
  buildTaskSourceContextFromRepo,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import {
  RESULT_LIMIT,
  type RepoOption
} from '@/lib/workspace/creation/smart-workspace-name-field-model'
import type { ItsaplanSourceConnection } from './use-itsaplan-source-connection'

const EMPTY_ISSUES: ItsaplanIssue[] = []
const EMPTY_PROJECTS: ItsaplanProject[] = []

export function useItsaplanComposerSource({
  selectedRepo,
  mode,
  debouncedQuery,
  connection
}: {
  selectedRepo: RepoOption | null
  mode: SmartNameMode
  debouncedQuery: string
  connection: ItsaplanSourceConnection
}): {
  itsaplanIssues: ItsaplanIssue[]
  itsaplanLoading: boolean
  itsaplanReadFailed: boolean
  itsaplanSourceContext: TaskSourceContext | null
} {
  const { hostContext, status, revision } = connection
  const instance = status?.connected ? (status.instance ?? null) : null
  const active = mode === 'itsaplan' && hostContext !== null && instance !== null
  // Why: reads go through the repo's host, so they never mix with the Tasks page's connection.
  const client = useMemo(
    () =>
      hostContext ? createItsaplanClientForTarget(taskSourceRuntimeTarget(hostContext)) : null,
    [hostContext]
  )
  const scopeKey = active ? `${hostContext.hostId}::${instance.id}::${revision}` : null

  const [projects, setProjects] = useState<{
    scopeKey: string
    list: ItsaplanProject[]
    failed: boolean
  } | null>(null)
  useEffect(() => {
    if (!client || !scopeKey) {
      return
    }
    let cancelled = false
    void client
      .listProjects()
      .then(
        (list) => ({ list, failed: false }),
        () => ({ list: EMPTY_PROJECTS, failed: true })
      )
      .then((result) => {
        if (!cancelled) {
          setProjects({ scopeKey, ...result })
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, scopeKey])
  const scopedProjects = projects && projects.scopeKey === scopeKey ? projects : null

  const repoDefault = selectedRepo?.defaultItsaplanProject
  const projectRef =
    repoDefault && repoDefault.instanceId === instance?.id
      ? repoDefault.projectRef
      : (scopedProjects?.list[0]?.ref ?? null)
  const search = debouncedQuery.trim()
  const query = useMemo<ItsaplanIssueListQuery | null>(
    () =>
      scopeKey && projectRef && isSmartWorkspaceSourceQueryWithinLimit(search)
        ? {
            projectRef,
            filters: { stateTypes: ['backlog', 'unstarted', 'started'] },
            ...(search ? { search } : {}),
            limit: RESULT_LIMIT
          }
        : null,
    [projectRef, scopeKey, search]
  )
  const requestKey = query ? `${scopeKey}::${JSON.stringify(query)}` : null
  const [issues, setIssues] = useState<{
    requestKey: string
    list: ItsaplanIssue[]
    failed: boolean
  } | null>(null)
  useEffect(() => {
    if (!client || !query || !requestKey) {
      return
    }
    let cancelled = false
    void client
      .listIssues(query)
      .then(
        (list) => ({ list, failed: false }),
        () => ({ list: EMPTY_ISSUES, failed: true })
      )
      .then((result) => {
        if (!cancelled) {
          setIssues({ requestKey, ...result })
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, query, requestKey])
  const currentIssues = issues && issues.requestKey === requestKey ? issues : null

  const itsaplanSourceContext = useMemo(
    () =>
      selectedRepo && instance
        ? buildTaskSourceContextFromRepo({
            provider: 'itsaplan',
            projectId: selectedRepo.id,
            repo: selectedRepo,
            providerIdentity: { provider: 'itsaplan', instanceId: instance.id, projectRef },
            accountLabel: instance.appUrl
          })
        : null,
    [instance, projectRef, selectedRepo]
  )

  // Without a repo default, the issue read waits on the project inventory.
  const inventoryPending = scopeKey !== null && projectRef === null && scopedProjects === null
  return {
    itsaplanIssues: currentIssues?.list ?? EMPTY_ISSUES,
    itsaplanLoading: (requestKey !== null && currentIssues === null) || inventoryPending,
    itsaplanReadFailed:
      currentIssues?.failed === true || (projectRef === null && scopedProjects?.failed === true),
    itsaplanSourceContext
  }
}
