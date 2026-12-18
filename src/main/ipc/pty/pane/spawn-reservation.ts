import { isWorktreeTerminalsSleepingError } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import type { PtySpawnOutcome } from '../spawn/spawn-outcome'
import type { PaneSpawnOperation } from './pane-spawn-operation'

import {
  pendingRuntimePaneCreatesByOwnerKey,
  type PaneSpawnReservationResult
} from './runtime-pane-create'

export {
  claimRuntimePaneCreate,
  makePaneSpawnReservationKey,
  pendingRuntimePaneCreatesByOwnerKey,
  releaseRuntimePaneCreate,
  type PendingRuntimePaneCreate,
  type RuntimePaneCreateClaim,
  type PaneSpawnReservationResult
} from './runtime-pane-create'

export type PaneSpawnReservation = {
  promise: Promise<PaneSpawnReservationResult>
  resolve: (result: PaneSpawnReservationResult) => void
  reject: (error: unknown) => void
  outcome?: PtySpawnOutcome
  operation?: PaneSpawnOperation
}
// Pane coordinates belong to independent owners across worktrees and execution hosts.
export const paneSpawnReservationsByOwnerKey = new Map<string, PaneSpawnReservation>()
export function reservePaneSpawn(paneKey: string): PaneSpawnReservation {
  let resolve!: (result: PaneSpawnReservationResult) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<PaneSpawnReservationResult>((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })
  promise.catch(() => {})
  const reservation = { promise, resolve, reject }
  paneSpawnReservationsByOwnerKey.set(paneKey, reservation)
  return reservation
}

/** Join a concurrent spawn; automatic slept-worktree refusal leaves a user wake free to start its own process. */
export async function joinPaneSpawn(
  reservation: PaneSpawnReservation
): Promise<PaneSpawnReservationResult | null> {
  try {
    return await reservation.promise
  } catch (error) {
    if (
      isWorktreeTerminalsSleepingError(error) ||
      (error instanceof Error && error.message === 'terminal_pane_unbound')
    ) {
      return null
    }
    throw error
  }
}

export async function reserveIdlePaneSpawn(ownerKey: string): Promise<PaneSpawnReservation> {
  for (;;) {
    const pendingCreate = pendingRuntimePaneCreatesByOwnerKey.get(ownerKey)
    if (pendingCreate) {
      await pendingCreate.promise
      continue
    }
    const pendingSpawn = paneSpawnReservationsByOwnerKey.get(ownerKey)
    if (pendingSpawn) {
      await pendingSpawn.promise.catch(() => {})
      continue
    }
    return reservePaneSpawn(ownerKey)
  }
}

export function clearPaneSpawnReservation(
  paneKey: string,
  reservation: PaneSpawnReservation
): void {
  if (paneSpawnReservationsByOwnerKey.get(paneKey) === reservation) {
    paneSpawnReservationsByOwnerKey.delete(paneKey)
  }
}

export function rejectPaneSpawnReservation(
  paneKey: string | null | undefined,
  reservation: PaneSpawnReservation | null | undefined,
  error: unknown
): void {
  if (!reservation) {
    return
  }
  reservation.reject(error)
  if (paneKey) {
    clearPaneSpawnReservation(paneKey, reservation)
  }
}

export function resolvePaneSpawnReservation<T extends PaneSpawnReservationResult>(
  paneKey: string | null | undefined,
  reservation: PaneSpawnReservation | null | undefined,
  response: T
): T {
  if (!reservation) {
    return response
  }
  reservation.resolve(response)
  if (paneKey) {
    clearPaneSpawnReservation(paneKey, reservation)
  }
  return response
}
