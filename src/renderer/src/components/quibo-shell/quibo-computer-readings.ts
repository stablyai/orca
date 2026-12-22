import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { QuiboComputerConnection, QuiboComputerOption } from './quibo-shell-types'

type ComputerReadings = {
  health: QuiboMachineHealth | null
  orgs: readonly QuiboOrgSummary[]
  snapshot: QuiboOrgSnapshot | null
  otherOrgSnapshots?: readonly QuiboOrgSnapshot[]
}

/** All Machines names no single computer, so only it may fall back to this one. */
export function allMachinesTarget(
  physicalComputers: readonly QuiboComputerOption[]
): RuntimeClientTarget {
  const remote = physicalComputers.find((c) => !c.isLocal && c.connection === 'connected')
  return remote?.target ?? { kind: 'local' }
}

export function dropOrgItems(org: QuiboOrgSummary): QuiboOrgSummary {
  return {
    ...org,
    online: false,
    needsYouCount: 0,
    openTasksCount: 0,
    runningAgentsCount: 0,
    waitingAgentsCount: 0
  }
}

export function dropSnapshotItems(snapshot: QuiboOrgSnapshot): QuiboOrgSnapshot {
  return {
    ...snapshot,
    org: dropOrgItems(snapshot.org),
    online: false,
    tickets: [],
    approvals: [],
    claims: []
  }
}

/** Readings outlive the connection, so a dropped computer keeps no health, no online engine and nothing to act on. */
export function liveReadings<T extends ComputerReadings>(
  connection: QuiboComputerConnection,
  readings: T
): T {
  if (connection === 'connected') {
    return readings
  }
  return {
    ...readings,
    health: null,
    orgs: readings.orgs.map(dropOrgItems),
    snapshot: readings.snapshot && dropSnapshotItems(readings.snapshot),
    ...(readings.otherOrgSnapshots ? { otherOrgSnapshots: [] } : {})
  }
}
