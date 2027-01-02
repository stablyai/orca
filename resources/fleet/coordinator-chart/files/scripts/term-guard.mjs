// A single coordinator (fixed ORCA_COORDINATOR_EPOCH) refuses to start when the opt-in HA set already used a higher
// term here: another copy may lead, and hosts would refuse this one anyway. It reads the HA state Secret's term and
// the Lease (both absent when HA never ran). The fleet vote in Orca (coordinator fence) is the second line.
import { readObject } from './kube-secret.mjs'

export async function guardCoordinatorTerm() {
  const raw = process.env.ORCA_COORDINATOR_EPOCH?.trim()
  if (!raw) { return }
  const epoch = Number(raw)
  if (!Number.isSafeInteger(epoch) || epoch < 1) {
    throw new Error(`ORCA_COORDINATOR_EPOCH must be a positive integer, got "${raw}"`)
  }
  const state = await readObject('api/v1', `secrets/${process.env.ORCA_HA_STATE_SECRET ?? 'orca-coordinator-state'}`)
  const lease = await readObject('apis/coordination.k8s.io/v1', `leases/${process.env.ORCA_HA_LEASE_NAME ?? 'orca-coordinator-leader'}`)
  const used = Math.max(
    Number(state?.metadata?.annotations?.['orca.coordinator/state-epoch'] ?? 0),
    lease?.spec?.leaseTransitions ? lease.spec.leaseTransitions + 1 : 0
  )
  // Strictly above: an equal term is the last HA leader's own term. Missing objects (HA never ran) read as 0;
  // any other API error has already thrown, so this never starts unchecked.
  if (used > 0 && epoch <= used) {
    throw new Error(
      `The HA coordinator already used term ${used} here (this one has ${epoch}). Stop the HA set first, then set ORCA_COORDINATOR_EPOCH above ${used} to run this single coordinator (values: epoch).`
    )
  }
  console.log(`term-guard: term ${epoch} is above every term used here (${used || 'none'})`)
}
