/** Set while this Orca is (or is becoming) a worker of one coordinator; read synchronously by the
 *  pairing paths, which then mint nothing for anyone else. */
let workerRole = false

export function setWorkerRole(active: boolean): void {
  workerRole = active
}

export function isWorkerRole(): boolean {
  return workerRole
}

export const WORKER_ROLE_PAIRING_GUIDANCE =
  'This Orca is a worker of a coordinator, so it pairs with nothing else. Run `orca leave` on it first, or turn the worker fleet on here (`orca orchestration fleet on`) so it rejoins its coordinator.'
