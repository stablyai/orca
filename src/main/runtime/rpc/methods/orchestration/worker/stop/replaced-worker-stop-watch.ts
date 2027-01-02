// Orca stopping a worker to start its Task on another agent, and anyone else stopping it meanwhile.
import type { OrcaRuntimeService } from '../../../../../orca-runtime'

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
  for (const replacement of all?.open.get(dispatchId) ?? []) {
    replacement.cancelled = true
    all?.cancelled.add(dispatchId)
  }
}
