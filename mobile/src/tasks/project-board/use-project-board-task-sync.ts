import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { githubRepoIdentityKey } from '../../../../src/shared/github/repositories/repository-identity-key'
import { resolveGitHubWorkItemTarget } from '../../../../src/shared/github/work-items/work-item-target'
import { getGitRemoteProviderIdentity } from '../../../../src/shared/project/host-setup/project-host-setup-projection'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { TaskRepo } from '../../../../src/shared/work-items/task-repo-selection'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  createGitHubTask,
  englishStatusFallback,
  gitHubStatusLabel,
  gitHubTaskSubtitle,
  projectRowGitHubRepository
} from '../item-detail/mobile-tasks-item-mapping'
import { taskItemResultKey } from '../item-detail/github-task-identity'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubWorkItem, RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { InvalidateTaskStreamsOptions } from '../task-list/task-stream-cache-sync'
import type { TasksView } from '../task-list/task-view'

export type ProjectBoardTaskSyncUpdate = {
  removed?: TaskItem
  mutatedItem?: TaskItem
}

type SyncTaskLists = (update?: ProjectBoardTaskSyncUpdate) => void

export type ProjectBoardTaskSyncModel = {
  client: RpcClient | null
  clientRef?: RefObject<RpcClient | null>
  tasksView?: TasksView
  githubMode?: 'items' | 'project'
  captureTaskListRefresh?: () => (
    left?: TaskItem,
    provider?: TaskProvider,
    mutatedItem?: TaskItem
  ) => void
  clearItemFailure: (key: string) => void
  invalidateTaskStreams?: (options?: InvalidateTaskStreamsOptions) => void
  refreshTaskStreams?: (options?: { join?: boolean }) => Promise<void>
}

function repoOriginMatchesRowTarget(
  repo: RepoSummary & Pick<TaskRepo, 'gitRemoteIdentity'>,
  targetKey: string | null
): boolean {
  if (!targetKey) {
    return true
  }
  // deriveGitRemoteIdentity prefers the `upstream` remote on forks; matching it means the row is the parent, not origin.
  const remoteIsUpstream = repo.gitRemoteIdentity?.remoteName === 'upstream'
  const originIdentity = getGitRemoteProviderIdentity(repo)
  if (originIdentity) {
    const matchesRemote = githubRepoIdentityKey(originIdentity) === targetKey
    return remoteIsUpstream ? !matchesRemote : matchesRemote
  }
  const canonicalKey = repo.gitRemoteIdentity?.canonicalKey?.trim().toLowerCase()
  if (canonicalKey) {
    const matchesRemote = canonicalKey === targetKey
    return remoteIsUpstream ? !matchesRemote : matchesRemote
  }
  // A fork pinned to origin issues must not stamp its local repoId onto an upstream row.
  if (
    repo.issueSourcePreference === 'origin' &&
    repo.upstream?.owner &&
    repo.upstream.repo &&
    githubRepoIdentityKey(repo.upstream) === targetKey
  ) {
    return false
  }
  return true
}

export function projectRowTaskItem(
  row: GitHubProjectRow,
  repo: (RepoSummary & Pick<TaskRepo, 'gitRemoteIdentity'>) | null,
  kind: 'issue' | 'pr',
  githubHost?: string
): Extract<TaskItem, { provider: 'github' }> | undefined {
  if (!row.content.number) {
    return undefined
  }
  const prRepo = githubHost
    ? (projectRowGitHubRepository(row, githubHost) ?? undefined)
    : !row.content.url
      ? (projectRowGitHubRepository(row, 'github.com') ?? undefined)
      : undefined
  if (!prRepo && !row.content.url) {
    return undefined
  }
  const normalizedState = row.content.state?.toUpperCase()
  const state: GitHubWorkItem['state'] =
    normalizedState === 'MERGED'
      ? 'merged'
      : normalizedState === 'CLOSED'
        ? 'closed'
        : row.content.isDraft
          ? 'draft'
          : 'open'
  const item = {
    id: `${kind}:${row.content.number}`,
    type: kind,
    number: row.content.number,
    title: row.content.title,
    state,
    url: row.content.url ?? '',
    labels: row.content.labels.map((label) => label.name),
    updatedAt: row.updatedAt,
    author: null,
    ...(prRepo ? { prRepo } : {})
  }
  const resolvedTarget = resolveGitHubWorkItemTarget(item)
  const targetKey = resolvedTarget ? githubRepoIdentityKey(resolvedTarget.repository) : null
  const resolvedRepo = repo && repoOriginMatchesRowTarget(repo, targetKey) ? repo : null
  if (resolvedRepo) {
    return createGitHubTask(resolvedRepo, item)
  }
  const source: GitHubWorkItem = {
    ...item,
    repoId: '',
    repoName: row.content.repository ?? ''
  }
  return {
    key: `github:${targetKey ?? ''}:${kind}:${row.content.number}`,
    provider: 'github' as const,
    title: item.title,
    subtitle: gitHubTaskSubtitle(source),
    status: gitHubStatusLabel(source, englishStatusFallback),
    updatedAt: item.updatedAt,
    source
  }
}

/**
 * Syncs cached task streams and lists after a GitHub Projects board mutation: stays at 0 extra
 * RPCs while the user remains on the board, and refreshes the active tab if they switched away.
 */
export function useProjectBoardTaskSync(model: ProjectBoardTaskSyncModel) {
  const {
    captureTaskListRefresh,
    clearItemFailure,
    client,
    clientRef,
    githubMode,
    invalidateTaskStreams,
    refreshTaskStreams,
    tasksView
  } = model
  const onProjectBoardRef = useRef(tasksView === 'board' && githubMode === 'project')
  useLayoutEffect(() => {
    onProjectBoardRef.current = tasksView === 'board' && githubMode === 'project'
  }, [githubMode, tasksView])

  return useCallback(
    (task?: ReturnType<typeof projectRowTaskItem>, repoId = ''): SyncTaskLists => {
      if (task) {
        // An upstream row has no repo ID, but the fork's list keeps its failure under the fork's.
        const source = { ...task.source, repoId: task.source.repoId || repoId }
        clearItemFailure(taskItemResultKey({ ...task, source }))
      }
      const generation = client?.getGeneration?.()
      const refreshList = captureTaskListRefresh?.()
      return (update) => {
        const { removed, mutatedItem } = update ?? {}
        const sameConnection =
          (!clientRef || clientRef.current === client) && client?.getGeneration?.() === generation
        if (onProjectBoardRef.current) {
          invalidateTaskStreams?.({
            provider: 'github',
            ...(removed ? { removed } : {}),
            activeConnection: sameConnection
          })
          return
        }
        if (refreshList) {
          refreshList(removed, 'github', mutatedItem ?? removed)
          return
        }
        invalidateTaskStreams?.({
          provider: 'github',
          ...(removed ? { removed } : {}),
          activeConnection: sameConnection
        })
        if (sameConnection) {
          void refreshTaskStreams?.({ join: true })
        }
      }
    },
    [
      captureTaskListRefresh,
      clearItemFailure,
      client,
      clientRef,
      invalidateTaskStreams,
      refreshTaskStreams
    ]
  )
}
