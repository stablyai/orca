import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'

/** One computer's reading of the selected organisation. */
export type QuiboPipelineComputer = {
  computer: QuiboComputerOption
  name: string
  snapshot: QuiboOrgSnapshot | null
  state: 'ready' | 'loading' | 'offline'
  error: string | null
}

type PipelineComputersInput = {
  activeComputer: QuiboComputerOption
  activeOrg: QuiboOrgSummary
  snapshot: QuiboOrgSnapshot | null
  fleet: readonly QuiboMachineOverview[]
}

function readComputer(
  computer: QuiboComputerOption,
  name: string,
  org: QuiboOrgSummary,
  loaded: QuiboOrgSnapshot | null
): QuiboPipelineComputer {
  // Why: after a switch the previous organisation's snapshot stays until the new one arrives.
  const snapshot = loaded?.org.name === org.name ? loaded : null
  const base = { computer, name, snapshot }
  if (computer.connection === 'connecting') {
    return { ...base, state: 'loading', error: null }
  }
  if (computer.connection !== 'connected') {
    return { ...base, state: 'offline', error: null }
  }
  if (snapshot) {
    const online = snapshot.online && !snapshot.error
    return { ...base, state: online ? 'ready' : 'offline', error: snapshot.error }
  }
  return { ...base, state: org.online ? 'loading' : 'offline', error: org.error }
}

/** The computers whose engine lists the selected organisation: one, or every one in All Machines. */
export function pipelineComputers({
  activeComputer,
  activeOrg,
  snapshot,
  fleet
}: PipelineComputersInput): QuiboPipelineComputer[] {
  if (activeComputer.isAllMachines) {
    const readings = fleet.flatMap((entry) => {
      const org = entry.orgs.find(({ name }) => name === activeOrg.name)
      const name = entry.health?.hostname || entry.computer.label
      return org ? [readComputer(entry.computer, name, org, entry.snapshot)] : []
    })
    if (readings.length > 0) {
      return readings
    }
  }
  return [readComputer(activeComputer, activeComputer.label, activeOrg, snapshot)]
}
