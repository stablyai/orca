import { createHash } from 'node:crypto'
import { profileStateAccessMachineIdentity } from '../../../persistence/profile-state/access/profile-state-access-identity'

/** Servers on one machine share capacity, so a coordinator groups them by this key. It is salted
 *  with the coordinator's key so it never works as a machine identifier anywhere else.
 *  `ORCA_MACHINE_ID` overrides it; without a machine id each instance is its own machine. */
export function workerMachineKey(
  coordinatorPublicKeyB64: string,
  instanceFallback: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const machine =
    env.ORCA_MACHINE_ID?.trim() ||
    profileStateAccessMachineIdentity() ||
    `instance:${instanceFallback}`
  return createHash('sha256').update(`${coordinatorPublicKeyB64}\0${machine}`).digest('hex')
}
