// Bridge projects (`\\wsl.localhost\…` run from Windows) counted by their distro's move state and
// WSL version, to gate automatic moves. Distro names only join the counts here; buckets leave.
import type {
  WslMoveOrchestratorParkReason,
  WslMoveOrchestratorRecord
} from '../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveOrchestratorAnswerOf } from '../../shared/wsl-move/wsl-move-orchestrator-answer'
import {
  bucketWslUsageCount,
  type WslUsageSnapshotProps
} from '../../shared/telemetry/schemas/telemetry-wsl-usage-event-schemas'

/**
 * An unmoved bridge project's distro move state. `none`: nothing against it (no record, idle,
 * pending, or done with these left behind), the set the move prompt is offered for; the window
 * alone knows whether the card showed, so no separate "prompted" state is claimed.
 */
export type WslUsageBridgeMoveState = 'none' | 'in_progress' | 'parked' | 'declined' | 'failed'

// A Record, so a new park reason fails the build until it is counted somewhere.
const PARKED_AS: Record<WslMoveOrchestratorParkReason, WslUsageBridgeMoveState> = {
  'not-now': 'parked',
  'removal-pending': 'parked',
  'finish-pending': 'parked',
  declined: 'declined',
  'export-incomplete': 'failed',
  'manifest-too-large': 'failed',
  'host-update-required': 'failed',
  'attempts-exhausted': 'failed',
  'path-conflict': 'failed',
  stuck: 'failed'
}

/** The orchestrator state a distro's bridge projects are counted under. */
export function wslUsageBridgeMoveState(
  record: WslMoveOrchestratorRecord | undefined
): WslUsageBridgeMoveState {
  const state = record?.state
  // The prompt answer outlives later states (#60251); a lost-record hold is Orca's guess, not one.
  const answer =
    record && !(state?.kind === 'parked' && state.stateLost)
      ? wslMoveOrchestratorAnswerOf(record)
      : undefined
  if (answer) {
    return answer.choice === 'not-asked' ? 'declined' : 'parked'
  }
  switch (state?.kind) {
    case undefined:
    case 'idle':
    case 'distro-gone':
    case 'pending':
    case 'done':
      return 'none'
    case 'deferred':
    case 'moving':
    case 'waiting-for-host':
      return 'in_progress'
    case 'backoff':
    case 'distro-replaced':
      return 'failed'
    case 'parked':
      // A hold Orca set after losing a record is its guess, not the user's decline.
      return state.stateLost ? 'parked' : PARKED_AS[state.reason]
  }
}

type BridgeCounts = Pick<
  WslUsageSnapshotProps,
  | 'bridge_projects'
  | 'bridge_projects_moved'
  | 'bridge_projects_wsl1'
  | 'bridge_projects_wsl2'
  | `bridge_projects_move_${WslUsageBridgeMoveState}`
>

const STATES: readonly WslUsageBridgeMoveState[] = [
  'none',
  'in_progress',
  'parked',
  'declined',
  'failed'
]

/**
 * Counts unmoved bridge projects by WSL version and move state; moved ones only as a total.
 * `distros`: lowercased distro name → WSL version. `records`: the running orchestrator's list;
 * null while it isn't running, which leaves the move-state buckets out rather than all `none`.
 */
export function countWslBridgeProjects(
  bridge: readonly { distro: string | null; bridge?: 'unmoved' | 'moved' }[],
  distros: ReadonlyMap<string, 1 | 2 | null>,
  records: readonly WslMoveOrchestratorRecord[] | null
): BridgeCounts {
  const unmoved = bridge.flatMap((project) =>
    project.bridge === 'unmoved' && project.distro ? [project.distro.toLowerCase()] : []
  )
  const versions = unmoved.map((distro) => distros.get(distro) ?? null)
  const counts: BridgeCounts = {
    bridge_projects: bucketWslUsageCount(unmoved.length),
    bridge_projects_moved: bucketWslUsageCount(
      bridge.filter((project) => project.bridge === 'moved').length
    ),
    bridge_projects_wsl1: bucketWslUsageCount(versions.filter((v) => v === 1).length),
    bridge_projects_wsl2: bucketWslUsageCount(versions.filter((v) => v === 2).length)
  }
  if (!records) {
    return counts
  }
  const byDistro = new Map(records.map((record) => [record.distro.toLowerCase(), record]))
  const tally = new Map<WslUsageBridgeMoveState, number>()
  for (const distro of unmoved) {
    const state = wslUsageBridgeMoveState(byDistro.get(distro))
    tally.set(state, (tally.get(state) ?? 0) + 1)
  }
  for (const state of STATES) {
    counts[`bridge_projects_move_${state}`] = bucketWslUsageCount(tally.get(state) ?? 0)
  }
  return counts
}
