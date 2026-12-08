// Bridge projects (`\\wsl.localhost\…` run from Windows) counted by their distro's move state and
// WSL version, to gate automatic moves. Distro names only join the counts here; buckets leave.
import type {
  WslMoveOrchestratorParkReason,
  WslMoveOrchestratorRecord
} from '../../shared/wsl-move/wsl-move-orchestrator-types'
import {
  bucketWslUsageCount,
  type WslUsageSnapshotProps
} from '../../shared/telemetry/schemas/telemetry-wsl-usage-event-schemas'

export type WslUsageBridgeMoveState =
  | 'none'
  | 'prompted'
  | 'in_progress'
  | 'parked'
  | 'declined'
  | 'moved'
  | 'failed'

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
  stuck: 'failed'
}

/** The orchestrator state a distro's bridge projects are counted under. */
export function wslUsageBridgeMoveState(
  record: WslMoveOrchestratorRecord | undefined
): WslUsageBridgeMoveState {
  const state = record?.state
  switch (state?.kind) {
    case undefined:
    case 'idle':
    case 'distro-gone':
      return 'none'
    // The state the move prompt is offered in, once the distro is running.
    case 'pending':
      return 'prompted'
    case 'deferred':
    case 'moving':
    case 'waiting-for-host':
      return 'in_progress'
    case 'done':
      return 'moved'
    case 'backoff':
    case 'restore-offered':
      return 'failed'
    case 'parked':
      // A hold Orca set after losing a record is its guess, not the user's decline.
      return state.stateLost ? 'parked' : PARKED_AS[state.reason]
  }
}

type BridgeCounts = Pick<
  WslUsageSnapshotProps,
  | 'bridge_projects'
  | 'bridge_projects_wsl1'
  | 'bridge_projects_wsl2'
  | `bridge_projects_move_${WslUsageBridgeMoveState}`
>

/**
 * `distros` are lowercased distro name → WSL version. `records` is the running orchestrator's
 * list; null while it isn't running, which leaves the move-state buckets out rather than all `none`.
 */
export function countWslBridgeProjects(
  bridgeDistros: readonly string[],
  distros: ReadonlyMap<string, 1 | 2 | null>,
  records: readonly WslMoveOrchestratorRecord[] | null
): BridgeCounts {
  const versions = bridgeDistros.map((distro) => distros.get(distro.toLowerCase()) ?? null)
  const counts: BridgeCounts = {
    bridge_projects: bucketWslUsageCount(bridgeDistros.length),
    bridge_projects_wsl1: bucketWslUsageCount(versions.filter((v) => v === 1).length),
    bridge_projects_wsl2: bucketWslUsageCount(versions.filter((v) => v === 2).length)
  }
  if (!records) {
    return counts
  }
  const byDistro = new Map(records.map((record) => [record.distro.toLowerCase(), record]))
  const tally = new Map<WslUsageBridgeMoveState, number>()
  for (const distro of bridgeDistros) {
    const state = wslUsageBridgeMoveState(byDistro.get(distro.toLowerCase()))
    tally.set(state, (tally.get(state) ?? 0) + 1)
  }
  const states: WslUsageBridgeMoveState[] = [
    'none',
    'prompted',
    'in_progress',
    'parked',
    'declined',
    'moved',
    'failed'
  ]
  for (const state of states) {
    counts[`bridge_projects_move_${state}`] = bucketWslUsageCount(tally.get(state) ?? 0)
  }
  return counts
}
