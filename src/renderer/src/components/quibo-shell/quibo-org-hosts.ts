import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { healthRows, readHealth, type HealthRow } from './quibo-factory-health'
import { pipelineComputers } from './quibo-pipeline-computers'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'

export type QuiboOrgHosts = {
  rows: readonly HealthRow[]
  online: number
  checking: boolean
  /** Every computer that the organisation has is in `rows`. */
  complete: boolean
}

/** The organisation's computers, for its Remote hosts page and the count that leads there. */
export function quiboOrgHosts(input: {
  activeComputer: QuiboComputerOption
  activeOrg: QuiboOrgSummary
  snapshot: QuiboOrgSnapshot | null
  fleet: readonly QuiboMachineOverview[]
}): QuiboOrgHosts {
  const computers = pipelineComputers(input)
  const own = new Set(computers.map(({ computer }) => computer.id))
  // A computer that never answered may not have this organisation at all.
  const rows = healthRows(readHealth(input)).filter(
    ({ reading }) => !reading || own.has(reading.computer.id)
  )
  return {
    rows,
    online: rows.filter(({ reading, machine }) =>
      reading ? reading.computer.connection === 'connected' : machine?.online
    ).length,
    checking: computers.some(({ state }) => state === 'loading'),
    complete: computers.some(
      ({ state, snapshot }) =>
        state === 'ready' &&
        snapshot !== null &&
        // An older computer reports a failed read as an empty list.
        (snapshot.unread ? !snapshot.unread.includes('machines') : snapshot.machines.length > 0)
    )
  }
}
