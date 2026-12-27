import type { AppState } from '@/store/types'
import { defaultScopeHost } from '../selection/default-creation-host'
import { getActiveWorkspaceOwnerTarget } from '../../../lib/workspace/ownership/resolved-worktree-execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Runtime whose forge CLIs preflight checks: the focused workspace's owner, else the default scope host. */
export function getLocalPreflightTarget(state: AppState): RuntimeClientTarget {
  return getActiveWorkspaceOwnerTarget(state) ?? defaultScopeHost(state.settings)
}
