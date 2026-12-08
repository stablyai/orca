import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { WORKER_JOIN_CAPABILITY } from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { useFleetDashboard, type FleetDashboardState } from './use-fleet-dashboard'
import { useFleetActions, type FleetActions } from './use-fleet-actions'
import { useWorkerJoin, type WorkerJoin } from './worker-join/use-worker-join'
import {
  useWorkerJoinDialogs,
  type WorkerJoinDialogs
} from './worker-join/worker-join-dialog-state'
import type { FleetCoordinatorRef } from './fleet-coordinators'

/** One coordinator's fleet as this client reads it: snapshot, owner actions and, where it takes
 *  joins, its join links, joined workers and joinable pools with their dialogs. */
export type FleetCoordinator = {
  ref: FleetCoordinatorRef
  state: FleetDashboardState
  actions: FleetActions
  /** Null where the coordinator does not take worker joins. */
  join: { join: WorkerJoin; dialogs: WorkerJoinDialogs } | null
  nowMs: number
}

/** live false reads once and keeps no stream open (a collapsed node in the tree). */
export function useFleetCoordinator(ref: FleetCoordinatorRef, live = true): FleetCoordinator {
  const state = useFleetDashboard(ref.target, live)
  const actions = useFleetActions(ref.target, state.reload)
  const joinable =
    useStructuredAgentSessionHostCapabilityState(ref.target, WORKER_JOIN_CAPABILITY) === 'supported'
  const join = useWorkerJoin(ref.target, joinable, state.snapshot?.at ?? null)
  const dialogs = useWorkerJoinDialogs()
  return {
    ref,
    state,
    actions,
    join: joinable ? { join, dialogs } : null,
    nowMs: state.snapshot ? Date.parse(state.snapshot.at) : 0
  }
}
