import { runEveryClose } from './runtime-environment-transport-lifecycle'

const generationByEnvironment = new Map<string, number>()
const MAX_TRACKED_ENVIRONMENTS = 512
// Removed servers' last generation, apart from live ones: a holder that captured the default must
// still see the removal, and churn here can never evict a live server's entry.
const retiredGenerationByEnvironment = new Map<string, number>()
let generationSequence = 0
let evictedGeneration = 0
type RetirementListener = (environmentIds: ReadonlySet<string>) => void
const retirementListeners = new Set<RetirementListener>()

/** Streams opened under an earlier generation can no longer deliver (their frames are discarded),
 *  so whoever owns them must close them when the generation moves on. */
export function onRuntimeEnvironmentTransportGenerationRetired(
  listener: RetirementListener
): () => void {
  retirementListeners.add(listener)
  return () => retirementListeners.delete(listener)
}

export function getRuntimeEnvironmentTransportGeneration(environmentId: string): number {
  return (
    generationByEnvironment.get(environmentId) ??
    retiredGenerationByEnvironment.get(environmentId) ??
    evictedGeneration
  )
}

export function advanceRuntimeEnvironmentTransportGeneration(environmentId: string): void {
  const generation = ++generationSequence
  retiredGenerationByEnvironment.delete(environmentId)
  generationByEnvironment.set(environmentId, generation)
  while (generationByEnvironment.size > MAX_TRACKED_ENVIRONMENTS) {
    const oldest = generationByEnvironment.keys().next()
    if (oldest.done) {
      break
    }
    evictedGeneration = Math.max(evictedGeneration, generationByEnvironment.get(oldest.value) ?? 0)
    generationByEnvironment.delete(oldest.value)
  }
  notifyRetired(new Set([environmentId]))
}

/** Retires removed servers' generations in one notification. Their new generation lives in a
 *  separate bounded map, so removals never push a live server's generation out of the tracked set,
 *  and every holder (including one that captured the default) sees the change. */
export function retireRuntimeEnvironmentTransportGenerations(
  environmentIds: ReadonlySet<string>
): void {
  if (environmentIds.size === 0) {
    return
  }
  for (const environmentId of environmentIds) {
    generationByEnvironment.delete(environmentId)
    retiredGenerationByEnvironment.delete(environmentId)
    retiredGenerationByEnvironment.set(environmentId, ++generationSequence)
  }
  while (retiredGenerationByEnvironment.size > MAX_TRACKED_ENVIRONMENTS) {
    const oldest = retiredGenerationByEnvironment.keys().next()
    if (oldest.done) {
      break
    }
    retiredGenerationByEnvironment.delete(oldest.value)
  }
  notifyRetired(environmentIds)
}

/** Every listener hears the retirement even when an earlier one throws; the first failure is
 *  rethrown after, so the removal watch retries this step. */
function notifyRetired(environmentIds: ReadonlySet<string>): void {
  runEveryClose([...retirementListeners].map((listener) => () => listener(environmentIds)))
}

export function _getRuntimeEnvironmentTransportGenerationCacheSize(): number {
  return generationByEnvironment.size
}
