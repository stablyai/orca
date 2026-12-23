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

// Capture the processed count so a claim landing after this observation is detected as newer.
export function captureHttpsOnlyObservation(): number {
  return processedHttpsOnlyGeneration
}

export function httpsOnlyObservationSuperseded(observation: number): boolean {
  return processedHttpsOnlyGeneration !== observation
}

export function preserveNewerHttpsOnlyObservation(
  published: GlobalSettings,
  current: GlobalSettings | null | undefined,
  observation: number
): GlobalSettings {
  return current && httpsOnlyObservationSuperseded(observation)
    ? { ...published, runtimePairingHttpsOnly: current.runtimePairingHttpsOnly }
    : published
}

export function invalidateHttpsOnlyWrites(): void {
  processedHttpsOnlyGeneration = ++httpsOnlyWriteGeneration
}

export function httpsOnlyPolicyDiffers(
  previous: GlobalSettings | null | undefined,
  next: GlobalSettings | null | undefined
): boolean {
  return previous?.runtimePairingHttpsOnly !== next?.runtimePairingHttpsOnly
}

export function invalidateHttpsOnlyWritesForObservation(
  previous: GlobalSettings | null | undefined,
  next: GlobalSettings | null | undefined
): void {
  if (httpsOnlyPolicyDiffers(previous, next)) {
    invalidateHttpsOnlyWrites()
  }
}

// Invalidated writes reconcile from a settled read unless superseded while it is in flight.
export async function reconcileInvalidatedHttpsOnly(args: {
  generation: number | null
  observation?: number
  set: (updater: (state: AppState) => Partial<AppState>) => void
}): Promise<void> {
  if (
    args.generation === null &&
    (args.observation === undefined || !httpsOnlyObservationSuperseded(args.observation))
  ) {
    return
  }
  const generationAtStart = httpsOnlyWriteGeneration
  const processedAtStart = processedHttpsOnlyGeneration
  let settled: GlobalSettings | undefined
  try {
    settled = await window.api.settings.get()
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
  args.set((state) => {
    if (!state.settings) {
      return state
    }
    const next = { ...state.settings, runtimePairingHttpsOnly: value }
    // Replies still in flight captured the old policy and must see this change as newer.
    invalidateHttpsOnlyWritesForObservation(state.settings, next)
    return { settings: next }
  })
}
