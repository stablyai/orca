import type { OrchestrationDb } from '../../db/orchestration-db'
import { listActiveHostWork } from '../../db/hosts/host-load'
import { heldPlaces, serializedPlacement } from '../../hosts/host-placement-holds'
import { noteRoomFreed } from '../../hosts/host-placement-wait'

// Pod hosts about to be deleted or wiped: placement skips them. A deleted pod's host stays here
// until its member is gone for good.
const closing = new Map<string, number>()
const CLOSING_FORGET_MS = 15 * 60_000

export function isPoolPodClosing(environmentId: string): boolean {
  return closing.has(environmentId)
}

/** Nothing runs on the pod's host and no start is on its way there. */
export function podHostStillIdle(db: OrchestrationDb, environmentId: string): boolean {
  return listActiveHostWork(db, environmentId).length === 0 && heldPlaces(environmentId) === 0
}

/**
 * Closes pod hosts the plan deletes or frees, inside a placement step: every start placed before it
 * holds its host by then, so a host that took one since the plan read it stays open (and is left
 * out of the result). Hosts busy when planned (a member that is gone) close as planned.
 */
export function closePodHosts(
  db: OrchestrationDb,
  hosts: readonly { environmentId: string; wasBusy: boolean }[]
): Promise<Set<string>> {
  return serializedPlacement(async () => {
    const nowMs = Date.now()
    for (const [environmentId, sinceMs] of closing) {
      if (nowMs - sinceMs > CLOSING_FORGET_MS) {
        closing.delete(environmentId)
      }
    }
    const closed = new Set<string>()
    for (const { environmentId, wasBusy } of hosts) {
      if (!wasBusy && !podHostStillIdle(db, environmentId)) {
        continue
      }
      closing.set(environmentId, closing.get(environmentId) ?? nowMs)
      closed.add(environmentId)
    }
    return closed
  })
}

/** A freed pod, or one a step closed but did not delete, takes work again. */
export function reopenPodHost(environmentId: string): void {
  if (closing.delete(environmentId)) {
    noteRoomFreed()
  }
}
