import type { OrchestrationDb } from '../orchestration-db'

type FollowUpHold = {
  botId: string
  environmentId: string
}

const activeHoldsByDb = new WeakMap<OrchestrationDb, Set<FollowUpHold>>()

/**
 * Reserves an in-memory slot hold while a settled remote Dispatch's `orchestration.send` follow-up
 * is in flight to a paired server, preventing concurrent starts from racing past the Bot's limit
 * before the new remote Dispatch is seeded locally.
 */
export function addRemoteFollowUpSlotHold(
  db: OrchestrationDb,
  hold: FollowUpHold
): () => void {
  let holds = activeHoldsByDb.get(db)
  if (!holds) {
    holds = new Set()
    activeHoldsByDb.set(db, holds)
  }
  const entry: FollowUpHold = { botId: hold.botId, environmentId: hold.environmentId }
  holds.add(entry)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    holds?.delete(entry)
  }
}

/** Counts in-flight remote follow-up holds for `botId`, optionally excluding one server. */
export function countRemoteFollowUpSlotHolds(
  db: OrchestrationDb,
  botId: string,
  excludeEnvironmentId?: string
): number {
  const holds = activeHoldsByDb.get(db)
  if (!holds || holds.size === 0) {
    return 0
  }
  let count = 0
  for (const hold of holds) {
    if (hold.botId !== botId) {
      continue
    }
    if (excludeEnvironmentId && hold.environmentId === excludeEnvironmentId) {
      continue
    }
    count += 1
  }
  return count
}

/** Visits each in-flight remote follow-up hold's `botId` (for per-Bot count maps). */
export function forEachRemoteFollowUpSlotHold(
  db: OrchestrationDb,
  onBotId: (botId: string) => void
): void {
  const holds = activeHoldsByDb.get(db)
  if (!holds) {
    return
  }
  for (const hold of holds) {
    onBotId(hold.botId)
  }
}
