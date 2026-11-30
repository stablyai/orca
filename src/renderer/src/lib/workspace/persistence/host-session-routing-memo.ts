// The last host routing, kept while its inputs are the same records: frame and tab writes reuse it.

import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { verifyMemoizedHostRouting } from '@/runtime/workspace-layout/testing/renderer-memo-oracles'
import type { HostPersistenceState, HostSessionRouting } from './workspace-session-host-persistence'

/** Everything routing reads. */
const routingInputs = (state: HostPersistenceState): readonly unknown[] => [
  state.repos,
  selectWorktreesByRepo(state),
  state.contestedPrimaryHostBySessionKey,
  state.restoredRuntimeHostIdByWorkspaceSessionKey,
  selectFolderWorkspaces(state),
  state.projectGroups
]

let last: { inputs: readonly unknown[]; routing: HostSessionRouting } | null = null

export function memoizedHostSessionRouting(
  state: HostPersistenceState,
  build: (state: HostPersistenceState) => HostSessionRouting
): HostSessionRouting {
  const inputs = routingInputs(state)
  if (last && inputs.every((input, at) => input === last?.inputs[at])) {
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyMemoizedHostRouting(state, last.routing, build)
    }
    return last.routing
  }
  const routing = build(state)
  last = { inputs, routing }
  return routing
}
