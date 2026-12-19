import {
  worktreeHostIdentity,
  type WorktreeMetaIdentitySource
} from '../../persistence/worktree-meta-host-identity'
import { pluginListedWorkspaceId } from '../workers/host-api/plugin-workspace-projection'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'

/**
 * The id `workspace.list` gives a checkout the runtime reported a Git change for. The identity
 * comes from the metadata row of the host that owns the checkout, as `worktree.list` builds it;
 * a checkout Orca holds no path-free id for answers null — no path-bearing id reaches a frame.
 */
export function pluginGitChangedWorkspaceId(
  store: WorktreeMetaIdentitySource | null | undefined,
  worktreeId: string
): string | null {
  // This forwarder only receives local watcher events, so the local host owns the row even when a
  // removed remote project left a stale legacy metadata row naming that host.
  const { identityKey } = worktreeHostIdentity(store, worktreeId, LOCAL_EXECUTION_HOST_ID)
  return identityKey ? (pluginListedWorkspaceId({ id: worktreeId, identityKey }) ?? null) : null
}
