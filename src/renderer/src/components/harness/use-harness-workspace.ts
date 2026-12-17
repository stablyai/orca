import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'

export type HarnessWorkspaceContext = {
  worktreeId: string | null
  repoId: string | null
  name: string
}

/** Runs target the active workspace; its repository decides which flow overrides apply. */
export function useHarnessWorkspace(): HarnessWorkspaceContext {
  const worktreeId = useAppStoreKey('activeWorktreeId')
  const worktree = useAppStoreFields(
    ['activeWorktreeId', 'worktreesByRepo', 'repos', 'activeWorkspaceExecutionHostId'],
    (state) =>
      state.activeWorktreeId
        ? findWorktreeById(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: findWorktreeById only reads the fields listed above, all of which are subscribed.
            state as AppState,
            state.activeWorktreeId
          )
        : null
  )
  return {
    worktreeId,
    repoId: worktree?.repoId ?? null,
    name: worktree?.displayName ?? worktreeId ?? ''
  }
}
