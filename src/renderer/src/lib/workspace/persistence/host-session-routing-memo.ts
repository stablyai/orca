// The last host routing, kept while its inputs are the same records: frame and tab writes reuse it.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { verifyMemoizedHostRouting } from '@/runtime/workspace-layout/testing/renderer-memo-oracles'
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
>

function routingStateOf(state: HostPersistenceState): HostRoutingState {
  return {
    repos: state.repos,
    worktreesByRepo: selectWorktreesByRepo(state),
    contestedPrimaryHostBySessionKey: state.contestedPrimaryHostBySessionKey,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups
  }
}

const ROUTING_FIELDS = [
  'repos',
  'worktreesByRepo',
  'contestedPrimaryHostBySessionKey',
  'restoredRuntimeHostIdByWorkspaceSessionKey',
  'folderWorkspaces',
  'projectGroups'
] as const satisfies readonly (keyof HostRoutingState)[]

let last: { inputs: HostRoutingState; routing: HostSessionRouting } | null = null

export function memoizedHostSessionRouting(
  state: HostPersistenceState,
  build: (state: HostRoutingState) => HostSessionRouting
): HostSessionRouting {
  const inputs = routingStateOf(state)
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return build(inputs)
  }
  if (last && ROUTING_FIELDS.every((field) => inputs[field] === last?.inputs[field])) {
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyMemoizedHostRouting(inputs, last.routing, build)
    }
    return last.routing
  }
  const routing = build(inputs)
  last = { inputs, routing }
  return routing
}
