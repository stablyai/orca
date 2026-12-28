// Where a message's agent works, named by the computer that holds the message: a paired server's workspace or
// project that shares its id with this computer's never names this computer's message, nor the reverse.
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'

/**
 * Whether a workspace id the host's catalog does not own may be looked up unqualified: this computer's SSH
 * workspaces, and a paired web window's servers. A server's id never names this computer's workspace.
 */
export function mayResolveUnownedWorkspace(hostId: ExecutionHostId): boolean {
  return hostId === LOCAL_EXECUTION_HOST_ID || isPairedWebClientWindow()
}

/** The project registered on `hostId`; with one id on several computers and none on it, this computer's. */
export function repoOnHost(
  repos: readonly Repo[],
  repoId: string,
  hostId: ExecutionHostId
): Repo | null {
  const rows = repos.filter((repo) => repo.id === repoId)
  if (rows.length <= 1) {
    return rows[0] ?? null
  }
  const on = (host: ExecutionHostId): Repo | undefined =>
    rows.find((repo) => getRepoExecutionHostId(repo) === host)
  return on(hostId) ?? on(LOCAL_EXECUTION_HOST_ID) ?? null
}

/** The message's workspace and its project, each as the store holds it, so renames show at once. */
export function useOwnerMessagePlace(
  worktreeId: string | null,
  hostId: ExecutionHostId
): { workspace: Worktree | null; repo: Repo | null } {
  const onHost = useWorktreeById(worktreeId, hostId)
  const unowned = useWorktreeById(onHost || !mayResolveUnownedWorkspace(hostId) ? null : worktreeId)
  const workspace = onHost ?? unowned
  const repoId = workspace?.repoId ?? null
  const repo = useAppStoreKey('repos', (repos) =>
    repoId ? repoOnHost(repos, repoId, hostId) : null
  )
  return { workspace, repo }
}
