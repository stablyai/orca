// The last host routing, kept while its inputs are the same records.
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { verifyMemoizedHostRouting } from '@/runtime/workspace-layout/testing/renderer-memo-oracles'
import {
  createReposSessionOwnershipProjection,
  createWorktreesSessionOwnershipProjection
} from '../ownership/worktree-catalog-ownership-equality'
import type { HostPersistenceState, HostSessionRouting } from './workspace-session-host-persistence'

/** Everything routing reads; the memo holds only these, never the whole store state. */
export type HostRoutingState = Pick<
  HostPersistenceState,
  | 'repos'
  | 'worktreesByRepo'
  | 'contestedPrimaryHostBySessionKey'
  | 'restoredRuntimeHostIdByWorkspaceSessionKey'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'hydratedRuntimeSessionHostIds'
  | 'contestedHostWorkspaceSessions'
>

const projectRepos = createReposSessionOwnershipProjection<HostRoutingState['repos']>()
const projectWorktrees =
  createWorktreesSessionOwnershipProjection<HostRoutingState['worktreesByRepo']>()

function routingStateOf(state: HostPersistenceState): HostRoutingState {
  return {
    repos: projectRepos(state.repos),
    worktreesByRepo: projectWorktrees(selectWorktreesByRepo(state)),
    contestedPrimaryHostBySessionKey: state.contestedPrimaryHostBySessionKey,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups,
    hydratedRuntimeSessionHostIds: state.hydratedRuntimeSessionHostIds,
    contestedHostWorkspaceSessions: state.contestedHostWorkspaceSessions
  }
}

const ROUTING_FIELDS = [
  'repos',
  'worktreesByRepo',
  'contestedPrimaryHostBySessionKey',
  'restoredRuntimeHostIdByWorkspaceSessionKey',
  'folderWorkspaces',
  'projectGroups',
  'hydratedRuntimeSessionHostIds',
  'contestedHostWorkspaceSessions'
] as const satisfies readonly (keyof HostRoutingState)[]

let last: { inputs: HostRoutingState; routing: HostSessionRouting } | null = null

export function memoizedHostSessionRouting(
  state: HostPersistenceState,
  build: (state: HostRoutingState) => HostSessionRouting
): HostSessionRouting {
  const inputs = routingStateOf(state)
  if (last && ROUTING_FIELDS.every((field) => inputs[field] === last?.inputs[field])) {
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test')
    ) {
      verifyMemoizedHostRouting(inputs, last.routing, build)
    }
    return last.routing
  }
  const routing = build(inputs)
  last = { inputs, routing }
  return routing
}
