// Orca stopping a worker to start its Task on another agent, and anyone else stopping it meanwhile.
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'

const CANCEL_SAVE_TRIES = 30
const CANCEL_SAVE_RETRY_MS = 1_000

type Replacement = { cancelled: boolean }
type Replacements = {
  open: Map<string, Set<Replacement>>
  /** Dispatches whose replacement someone cancelled: a replacement that fails later moves no further. */
  cancelled: Set<string>
}

const replacements = new WeakMap<OrcaRuntimeService, Replacements>()

/** Watches a worker Orca is replacing, until `done`: a stop anyone else asks for joins Orca's own
 *  and reads as its success, so it must cancel the replacement here. `movedFrom`: the worker this
 *  one itself replaced, whose stop ends the whole chain. */
export function watchReplacedWorkerStops(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  movedFrom?: string
): { cancelled: () => boolean; done: () => void } {
  const all = replacements.get(runtime) ?? { open: new Map(), cancelled: new Set() }
  replacements.set(runtime, all)
  const open = all.open.get(dispatchId) ?? new Set<Replacement>()
  all.open.set(dispatchId, open)
  // A stop between the hand-off and its move cancels the move too.
  const replacement: Replacement = { cancelled: [...open].some((other) => other.cancelled) }
  open.add(replacement)
  const cancelled = () =>
    replacement.cancelled || (movedFrom !== undefined && all.cancelled.has(movedFrom))
  return {
    cancelled,
    done: () => {
      if (cancelled()) {
        all.cancelled.add(dispatchId)
      }
      open.delete(replacement)
      if (open.size === 0) {
        all.open.delete(dispatchId)
      }
    }
  }
}

/** Someone asked for this worker to stop, so nothing may start in its place. */
export function cancelWorkerReplacement(runtime: OrcaRuntimeService, dispatchId: string): void {
  const all = replacements.get(runtime)
  const open = all?.open.get(dispatchId)
  if (!open?.size) {
    return
  }
  for (const replacement of open) {
    replacement.cancelled = true
  }
  all?.cancelled.add(dispatchId)
  saveCancelled(runtime.parts.orchestration.getOrchestrationDb(), dispatchId, CANCEL_SAVE_TRIES)
}

/** A restart before the move ends must not report a stop someone asked for as a failed move. */
function saveCancelled(db: OrchestrationDb, dispatchId: string, tries: number): void {
  if (db.isClosed) {
    return
  }
  try {
    db.fallbackResults.update(dispatchId, { cancelled: true })
  } catch (error) {
    console.warn('[orchestration] could not save a cancelled worker move', dispatchId, error)
    if (tries > 1) {
      setTimeout(() => saveCancelled(db, dispatchId, tries - 1), CANCEL_SAVE_RETRY_MS).unref?.()
    }
  }
}
