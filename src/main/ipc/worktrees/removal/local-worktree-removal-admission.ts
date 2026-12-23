import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  SshHostNotServedError,
  SSH_WORKTREE_REMOVAL_NOT_SERVED_MESSAGE
} from '../../../providers/ssh-host-not-served-error'
import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { assertRemovalHostMatchesRepoRow } from '../repo-host-ownership'

/** Forced or not, a removal may not read an offline workspace's files from Windows; Orca can only forget it. */
export function assertWorktreeRemovalOnline(repo: Pick<Repo, 'path'>, worktreePath: string): void {
  assertWslBridgePathOnline(repo.path)
  assertWslBridgePathOnline(worktreePath)
}

/** A Git worktree this main removes: its own host's row, never an SSH project it doesn't serve. */
export function assertLocalWorktreeRemovalServed(
  repo: Repo,
  repoId: string,
  removalHostId: ExecutionHostId
): void {
  assertRemovalHostMatchesRepoRow(repo, repoId, removalHostId)
  if (repo.connectionId) {
    throw new SshHostNotServedError(repo.connectionId, SSH_WORKTREE_REMOVAL_NOT_SERVED_MESSAGE)
  }
}
