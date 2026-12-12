import {
  worktreeHostIdentity,
  type WorktreeMetaIdentitySource
} from '../../persistence/worktree-meta-host-identity'
import { pluginListedWorkspaceId } from '../workers/host-api/plugin-workspace-projection'

/**
 * The id `workspace.list` gives a checkout the runtime reported a Git change for. The identity
 * comes from the metadata row of the host that owns the checkout, as `worktree.list` builds it;
 * a checkout Orca holds no path-free id for answers null — no path-bearing id reaches a frame.
 */
export function pluginGitChangedWorkspaceId(
  store: WorktreeMetaIdentitySource | null | undefined,
  worktreeId: string
): string | null {
  const { identityKey } = worktreeHostIdentity(store, worktreeId)
  return identityKey ? (pluginListedWorkspaceId({ id: worktreeId, identityKey }) ?? null) : null
}
