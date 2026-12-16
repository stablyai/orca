import { useEffect } from 'react'
import { useStore } from 'zustand'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  gitGraphTabExecutionHostId,
  useGitGraphScope
} from '@/lib/source-control/graph/git-graph-tab'
import { gitGraphHistoryForTab } from './git-graph-tab-controllers'
import type {
  GitHistoryRefs,
  GitHistoryResult
} from '../../../../../shared/git/history/git-history-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export function gitGraphFilterSupported(result?: GitHistoryResult): boolean | undefined {
  return result ? result.refs !== undefined : undefined
}

export function useGitGraphHistory(
  worktreeId: string,
  fileId: string,
  executionHostId?: ExecutionHostId
) {
  const filter = useAppStoreKey(
    'gitGraphFiltersByWorktree',
    (gitGraphFiltersByWorktree) => gitGraphFiltersByWorktree?.[worktreeId] ?? 'all'
  )
  const resolvedHostId =
    executionHostId ?? gitGraphTabExecutionHostId(fileId, worktreeId) ?? undefined
  const controller = gitGraphHistoryForTab(fileId, worktreeId, resolvedHostId)
  const scope = useGitGraphScope(worktreeId, controller.executionHostId ?? resolvedHostId)
  const view = useStore(controller.view)
  useEffect(() => controller.attach(), [controller])

  return {
    ...view,
    filter,
    scope,
    controller,
    changeFilter: (refs: GitHistoryRefs) =>
      useAppStore.setState((state) => ({
        gitGraphFiltersByWorktree: {
          ...state.gitGraphFiltersByWorktree,
          [worktreeId]: Array.isArray(refs) ? [...new Set(refs)].sort() : refs
        }
      })),
    refresh: controller.refresh,
    loadMore: controller.loadMore,
    reveal: controller.reveal
  }
}
