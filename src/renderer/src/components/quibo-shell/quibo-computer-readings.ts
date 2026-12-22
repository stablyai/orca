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
}

/** All Machines names no single computer, so only it may fall back to this one. */
export function allMachinesTarget(
  physicalComputers: readonly QuiboComputerOption[]
): RuntimeClientTarget {
  const remote = physicalComputers.find((c) => !c.isLocal && c.connection === 'connected')
  return remote?.target ?? { kind: 'local' }
}

/** Readings outlive the connection, so a dropped computer keeps no health and no online engine. */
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
    orgs: readings.orgs.map((org) => ({ ...org, online: false })),
    snapshot: readings.snapshot && { ...readings.snapshot, online: false }
  }
}
