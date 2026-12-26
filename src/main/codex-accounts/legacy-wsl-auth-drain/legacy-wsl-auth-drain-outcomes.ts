import type { PaneStartWatch } from './pane-start-watch'

/** How each distro's last legacy Codex auth drain this run ended; tells when the drain can go. */
export const LEGACY_WSL_AUTH_DRAIN_OUTCOMES = ['nothing', 'drained', 'deferred', 'failed'] as const
export type LegacyWslAuthDrainOutcome = (typeof LEGACY_WSL_AUTH_DRAIN_OUTCOMES)[number]

type LegacyWslRuntimeAuthDestination = {
  authContents: string
  linuxHomePath: string
}

/** `null`: whose login it is could not be told. */
export type LegacyWslRuntimeAuthDestinationResult =
  | LegacyWslRuntimeAuthDestination
  | 'no-matching-login'
  | null

/** `unknown`: Codex may still have an older copy of the login. */
export type LegacyWslAuthDrainStatus = 'complete' | 'pending' | 'unknown'

export type LegacyWslAuthDrainStartOptions = {
  throwOnFailure?: boolean
  /** Repeats a drain after a slow WSL start: every launch into its `askedHome` gets this if it ends `unknown`. */
  unknownError?: unknown
  /** The home Codex would have started in when the launch was asked for. */
  askedHome?: string | null
  /** The home it would start in now. */
  codexHome?: () => string | null
  /** Ends a launch that still waits for another drain. */
  signal?: AbortSignal
  /** The pane may wait for a slow WSL start. */
  paneStartWatch?: PaneStartWatch
}

export type RunningDrain = {
  task: Promise<LegacyWslAuthDrainStatus>
  /** Set for a repeat after a slow WSL start. */
  unknownError?: unknown
  askedHome?: string | null
}

const MAX_DISTROS = 128
const byDistro = new Map<string, LegacyWslAuthDrainOutcome>()

export function noteLegacyWslAuthDrainOutcome(
  distroKey: string,
  outcome: LegacyWslAuthDrainOutcome
): void {
  byDistro.delete(distroKey)
  byDistro.set(distroKey, outcome)
  if (byDistro.size > MAX_DISTROS) {
    byDistro.delete(byDistro.keys().next().value!)
  }
}

/** A look that found nothing settles a failed drain; what another drain did since stays. */
export function noteNothingAfterFailedDrain(distroKey: string): void {
  if (byDistro.get(distroKey) === 'failed') {
    noteLegacyWslAuthDrainOutcome(distroKey, 'nothing')
  }
}

/** Distros per outcome; null before any drain ran this launch. */
export function legacyWslAuthDrainOutcomeCounts(): Record<
  LegacyWslAuthDrainOutcome,
  number
> | null {
  if (byDistro.size === 0) {
    return null
  }
  const counts = { nothing: 0, drained: 0, deferred: 0, failed: 0 }
  for (const outcome of byDistro.values()) {
    counts[outcome] += 1
  }
  return counts
}
