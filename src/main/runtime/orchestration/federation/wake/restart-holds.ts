import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  deleteRestartHold,
  listRestartHoldsForHome,
  openRestartHold,
  readRestartHold,
  recordRestartVerdict,
  listAnsweredRestartHolds,
  type RestartHoldVerdict
} from '../../db/federation/restart-hold-store'

type HoldRuntime = { getOrchestrationDb(): OrchestrationDb }

export type RestartHoldAnswer = { dispatchId: string; holdId: string; verdict: RestartHoldVerdict }

// Keyed by the database: callers pass their own runtime wrappers, but share the one database.
const listeners = new WeakMap<OrchestrationDb, Set<(answer: RestartHoldAnswer) => void>>()

/** Offers every unsettled answer to the listeners; each takes the one for its own hold. */
function deliver(runtime: HoldRuntime): void {
  const db = runtime.getOrchestrationDb()
  const subscribed = listeners.get(db)
  if (!subscribed || subscribed.size === 0) {
    return
  }
  for (const hold of listAnsweredRestartHolds(db)) {
    if (!hold.verdict) {
      continue
    }
    const answer = { dispatchId: hold.dispatchId, holdId: hold.holdId, verdict: hold.verdict }
    for (const listener of subscribed) {
      try {
        listener(answer)
      } catch (error) {
        console.warn('[orchestration] restart hold listener failed', answer, error)
      }
    }
  }
}

/**
 * Holds work a remote home owns that this host would resume after restarting, until that home says
 * go (resume it) or superseded (it moved on: never start it). The same hold comes back while open.
 */
export function holdRestartedWorker(
  runtime: HoldRuntime,
  hold: { dispatchId: string; heldAt: string }
): { holdId: string } {
  return {
    holdId: openRestartHold(runtime.getOrchestrationDb(), hold.dispatchId, hold.heldAt).holdId
  }
}

/** Answers for unsettled holds, also ones given before this subscribed or before a restart, are
 *  offered now and on each new answer: a listener keeps to its holdId and settles it when done. */
export function onRestartHoldAnswer(
  runtime: HoldRuntime,
  listener: (answer: RestartHoldAnswer) => void
): () => void {
  const db = runtime.getOrchestrationDb()
  const subscribed = listeners.get(db) ?? new Set()
  listeners.set(db, subscribed)
  subscribed.add(listener)
  deliver(runtime)
  return () => subscribed.delete(listener)
}

/** The resumer acted on its answer: the hold is gone. */
export function settleRestartHold(runtime: HoldRuntime, holdId: string): void {
  deleteRestartHold(runtime.getOrchestrationDb(), holdId)
}

/** The home's answer, bound to the hold it saw (heldAt); null when no restart hold is open here. */
export function answerRestartHold(
  runtime: HoldRuntime,
  answer: { dispatchId: string; heldAt: string; verdict: RestartHoldVerdict }
): { status: 'released' | 'superseded' | 'stale_answer' } | null {
  const db = runtime.getOrchestrationDb()
  const hold = readRestartHold(db, answer.dispatchId)
  if (!hold) {
    return null
  }
  if (!recordRestartVerdict(db, answer.dispatchId, answer.heldAt, answer.verdict)) {
    return { status: 'stale_answer' }
  }
  deliver(runtime)
  return { status: answer.verdict === 'go' ? 'released' : 'superseded' }
}

/** Unanswered restart holds the calling home should answer, as status reports wake holds. */
export function restartHoldsForHome(
  runtime: { getExistingOrchestrationDb(): OrchestrationDb | null },
  homeFingerprint: string | undefined
): { dispatchId: string; wokeAt: string }[] {
  // Status must not create the database or wait on its load: none open means nothing is held.
  const db = homeFingerprint ? runtime.getExistingOrchestrationDb() : null
  if (!db || !homeFingerprint) {
    return []
  }
  return listRestartHoldsForHome(db, homeFingerprint).map((hold) => ({
    dispatchId: hold.dispatchId,
    wokeAt: hold.heldAt
  }))
}
