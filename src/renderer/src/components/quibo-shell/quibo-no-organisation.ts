import type { QuiboComputerConnection, QuiboMachineOverview } from './quibo-shell-types'

type OrganisationReading = {
  connection: QuiboComputerConnection
  loading: boolean
  failed: boolean
  /** The selected computer itself returned the list, not the one selected before it. */
  answered: boolean
  orgCount: number
  /** Every computer when All Machines is selected, otherwise null. */
  fleet: readonly QuiboMachineOverview[] | null
}

/** True only when every computer in view answered and none has an organisation. */
export function hasConfirmedNoOrganisation({
  connection,
  loading,
  failed,
  answered,
  orgCount,
  fleet
}: OrganisationReading): boolean {
  if (connection !== 'connected' || loading || failed || !answered || orgCount > 0) {
    return false
  }
  return (fleet ?? []).every(
    (machine) =>
      machine.computer.connection === 'connected' &&
      machine.orgsAnswered === true &&
      machine.orgs.length === 0
  )
}
