import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AppState } from '../../types'

// HTTPS-only replies are claimed only in issue order, so an older committed reply arriving
// first still reconciles after a failed newer toggle, while a stale reply never overwrites.
let httpsOnlyWriteGeneration = 0
let processedHttpsOnlyGeneration = 0

export function nextHttpsOnlyWriteGeneration(): number {
  return ++httpsOnlyWriteGeneration
}

export function claimHttpsOnlyGeneration(generation: number | null): boolean {
  if (generation === null || generation <= processedHttpsOnlyGeneration) {
    return false
  }
  processedHttpsOnlyGeneration = generation
  return true
}

export function httpsOnlyGenerationIsProcessed(generation: number): boolean {
  return generation <= processedHttpsOnlyGeneration
}

export function invalidateHttpsOnlyWrites(): void {
  processedHttpsOnlyGeneration = ++httpsOnlyWriteGeneration
}

export function invalidateHttpsOnlyWritesForObservation(
  previous: GlobalSettings | null | undefined,
  next: GlobalSettings | null | undefined
): void {
  if (previous?.runtimePairingHttpsOnly !== next?.runtimePairingHttpsOnly) {
    invalidateHttpsOnlyWrites()
  }
}

// Invalidated writes reconcile from a settled read unless superseded while it is in flight.
export async function reconcileInvalidatedHttpsOnly(args: {
  generation: number | null
  set: (updater: (state: AppState) => Partial<AppState>) => void
}): Promise<void> {
  if (args.generation === null) {
    return
  }
  const generationAtStart = httpsOnlyWriteGeneration
  const processedAtStart = processedHttpsOnlyGeneration
  let settled: GlobalSettings | undefined
  try {
    settled = (await window.api.settings.get()) as GlobalSettings | undefined
  } catch {
    return
  }
  if (
    !settled ||
    httpsOnlyWriteGeneration !== generationAtStart ||
    processedHttpsOnlyGeneration !== processedAtStart
  ) {
    return
  }
  const value = settled.runtimePairingHttpsOnly
  args.set((state) =>
    state.settings ? { settings: { ...state.settings, runtimePairingHttpsOnly: value } } : state
  )
}
