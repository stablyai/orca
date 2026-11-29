// The last host routing, kept while its inputs are the same records: frame and tab writes reuse it.

import { verifyMemoizedHostRouting } from '@/runtime/workspace-layout/testing/renderer-memo-oracles'
import type { HostPersistenceState, HostSessionRouting } from './workspace-session-host-persistence'

/** Everything routing reads. */
const routingInputs = (state: HostPersistenceState): readonly unknown[] => [
  state.repos,
  state.worktreesByRepo,
  state.contestedPrimaryHostBySessionKey,
  state.restoredRuntimeHostIdByWorkspaceSessionKey,
  state.folderWorkspaces,
  state.projectGroups
]

let last: { inputs: readonly unknown[]; routing: HostSessionRouting } | null = null

export function memoizedHostSessionRouting(
  state: HostPersistenceState,
  build: (state: HostPersistenceState) => HostSessionRouting
): HostSessionRouting {
  const inputs = routingInputs(state)
  if (last && inputs.every((input, at) => input === last?.inputs[at])) {
    verifyMemoizedHostRouting(state, last.routing, build)
    return last.routing
  }
  const routing = build(state)
  last = { inputs, routing }
  return routing
}
