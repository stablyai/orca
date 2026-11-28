import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { resolveWorkspaceDirectory } from '@/lib/workspace/paths/workspace-directory'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'

export type NativeChatSessionWorkspace = {
  hostId: ExecutionHostId | null
  folder: string | null
  repo: Repo | null
}

const NO_WORKSPACE: NativeChatSessionWorkspace = { hostId: null, folder: null, repo: null }

/** Where this chat's workspace lives: its host, its folder, and the project it belongs to. */
export function useNativeChatSessionWorkspace(
  worktreeId: string | undefined
): NativeChatSessionWorkspace {
  return useAppStore(
    useShallow((state) => {
      if (!worktreeId) {
        return NO_WORKSPACE
      }
      const worktree = findKnownWorktreeById(state, worktreeId)
      const repo = worktree?.repoId
        ? (state.repos.find((entry) => entry.id === worktree.repoId) ?? null)
        : null
      return {
        hostId: worktree ? getWorktreeExecutionHostId(worktree, repo ?? undefined) : null,
        folder: resolveWorkspaceDirectory(state, worktreeId),
        repo
      }
    })
  )
}
