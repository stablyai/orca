import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  createGitHubTask,
  projectRowGitHubRepository
} from '../item-detail/mobile-tasks-item-mapping'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubWorkItem, RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { InvalidateTaskStreamsOptions } from '../task-list/task-stream-cache-sync'
import type { TasksView } from '../task-list/task-view'

export type ProjectBoardTaskSyncModel = {
  client: RpcClient | null
  clientRef?: RefObject<RpcClient | null>
  tasksView?: TasksView
  githubMode?: 'items' | 'project'
  captureTaskListRefresh?: () => (left?: TaskItem, provider?: TaskProvider) => void
  invalidateTaskStreams?: (options?: InvalidateTaskStreamsOptions) => void
  refreshTaskStreams?: (options?: { join?: boolean }) => Promise<void>
}

export function projectRowRemovedTask(
  row: GitHubProjectRow,
  repo: RepoSummary | null,
  kind: 'issue' | 'pr',
  githubHost?: string
): Extract<TaskItem, { provider: 'github' }> | undefined {
  if (!repo || !row.content.number || !row.content.url) {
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
  const prRepo = githubHost ? (projectRowGitHubRepository(row, githubHost) ?? undefined) : undefined
  return createGitHubTask(repo, {
    id: `${kind}:${row.content.number}`,
    type: kind,
    number: row.content.number,
    title: row.content.title,
    state,
    url: row.content.url,
    labels: row.content.labels.map((label) => label.name),
    updatedAt: row.updatedAt,
    author: null,
    ...(prRepo ? { prRepo } : {})
  })
}

/**
 * Syncs cached task streams and lists after a GitHub Projects board mutation: stays at 0 extra
 * RPCs while the user remains on the board, and refreshes the active tab if they switched away.
 */
export function useProjectBoardTaskSync(model: ProjectBoardTaskSyncModel) {
  const {
    captureTaskListRefresh,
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

  return useCallback((): ((removed?: TaskItem) => void) => {
    const generation = client?.getGeneration?.()
    const refreshList = captureTaskListRefresh?.()
    return (removed) => {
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
        refreshList(removed, 'github')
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
  }, [captureTaskListRefresh, client, clientRef, invalidateTaskStreams, refreshTaskStreams])
}
