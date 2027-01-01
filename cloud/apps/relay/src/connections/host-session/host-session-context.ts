import { RELAY_DEFAULT_REGION, type RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import type { RelayAssignmentStore } from '../../assignment/assignment-store.js'
import type { RelayConfig } from '../../config.js'
import type { RelayCredentialStore } from '../../credentials/credential-store.js'
import type { RelayRuntimeObserver } from '../../observability/relay-runtime-observer.js'
import type { CellReserveAdmission } from './cell-reserve-admission.js'

// What every host-session owner runs against.
export type HostSessionContext = {
  readonly config: RelayConfig
  readonly store: RelayCredentialStore
  readonly assignments: RelayAssignmentStore
  readonly observer: RelayRuntimeObserver
  readonly now: () => number
  readonly cellIncarnation: string | undefined
  readonly reserveAdmission: CellReserveAdmission | undefined
}

export type RelayIdentityKey = { userId: string; relayHostId: string }

export function hostSessionKey(userId: string, hostId: string): string {
  return `${userId}\0${hostId}`
}

// Matches the runtime metrics event so a log line and a metric point can be
// joined back to the process that emitted them.
export function cellLogIdentity({ config }: Pick<HostSessionContext, 'config'>): {
  role: string
  cellId: string
  region: RelayRegion
} {
  return {
    role: config.role,
    cellId: config.cellId,
    region: config.region ?? RELAY_DEFAULT_REGION
  }
}
