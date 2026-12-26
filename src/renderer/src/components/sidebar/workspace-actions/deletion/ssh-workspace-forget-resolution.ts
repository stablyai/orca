import {
  isRuntimeOwnedSshTargetId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'

/** Choose normal deletion or forget-only from the route a removal would take, or the offline bridge. */
export type SshWorkspaceForgetResolution =
  | { kind: 'not-ssh' }
  // A saved target whose workspace this client can only forget.
  | { kind: 'saved'; targetId: string }
  // Removed targets keep only their local records.
  | { kind: 'ghost'; targetId: string }
  // A local workspace inside a WSL distro Orca no longer opens from Windows.
  | { kind: 'wsl-offline'; distro: string; executionHostId: ExecutionHostId | null }
  // A workspace whose project is no longer in Orca; only Orca's local records can be removed.
  | { kind: 'orphaned-project'; executionHostId: ExecutionHostId | null }

export function resolveSshWorkspaceForget(args: {
  route: WorktreeOperationRoute | null
  // Keys are configured SSH target ids (targets that still exist in settings).
  sshTargetLabels: ReadonlyMap<string, string>
}): SshWorkspaceForgetResolution {
  const host = parseExecutionHostId(args.route?.executionHostId)
  // An Orca server deletes the SSH workspaces it serves; this app's main serves no ssh: host, connected or not.
  if (
    host?.kind !== 'ssh' ||
    args.route?.runtimeEnvironmentId ||
    // Runtime-owned ephemeral targets manage their lifecycle and must never become user-facing ghosts.
    isRuntimeOwnedSshTargetId(host.targetId)
  ) {
    return { kind: 'not-ssh' }
  }
  return args.sshTargetLabels.has(host.targetId)
    ? { kind: 'saved', targetId: host.targetId }
    : { kind: 'ghost', targetId: host.targetId }
}
