// Orca stopping a worker to start its Task on another agent, and anyone else stopping it meanwhile.
import type { OrcaRuntimeService } from '../../../../../orca-runtime'

type Replacement = { cancelled: boolean; settled: PromiseWithResolvers<boolean> }

const replacements = new WeakMap<OrcaRuntimeService, Map<string, Set<Replacement>>>()

/** Watches a worker Orca is replacing, until `done`: a stop anyone else asks for joins Orca's own
 *  and reads as its success, so it must cancel the replacement here. */
export function watchReplacedWorkerStops(
  runtime: OrcaRuntimeService,
  dispatchId: string
): { cancelled: () => boolean; done: () => void } {
  const byDispatch = replacements.get(runtime) ?? new Map<string, Set<Replacement>>()
  replacements.set(runtime, byDispatch)
  const open = byDispatch.get(dispatchId) ?? new Set<Replacement>()
  byDispatch.set(dispatchId, open)
  const replacement: Replacement = { cancelled: false, settled: Promise.withResolvers<boolean>() }
  open.add(replacement)
  return {
    cancelled: () => replacement.cancelled,
    done: () => {
      replacement.settled.resolve(replacement.cancelled)
      open.delete(replacement)
      if (open.size === 0) {
        byDispatch.delete(dispatchId)
      }
    }
  }
}

// A failed start can queue its own handoff before the original move sees its receipt.
export function predecessorCancelled(runtime: OrcaRuntimeService, dispatchId: string) {
  const open = replacements.get(runtime)?.get(dispatchId)
  if (!open?.size) {
    return undefined
  }
  return Promise.all([...open].map((entry) => entry.settled.promise)).then((results) =>
    results.some(Boolean)
  )
}

/** Someone asked for this worker to stop, so nothing may start in its place. */
export function cancelWorkerReplacement(runtime: OrcaRuntimeService, dispatchId: string): void {
  for (const replacement of replacements.get(runtime)?.get(dispatchId) ?? []) {
    replacement.cancelled = true
  }
}
