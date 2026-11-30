import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'

/** A Run coordinator's chat as a custody handle; null for a terminal coordinator. */
export function coordinatorCustodyHandle(coordinator: {
  orcaSessionId: string | null
}): string | null {
  const id = coordinator.orcaSessionId
  return id && isOrcaSessionId(id) ? formatOrcaSessionAddress(id) : null
}
