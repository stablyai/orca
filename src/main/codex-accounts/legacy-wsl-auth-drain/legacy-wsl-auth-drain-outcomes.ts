/** How each distro's last legacy Codex auth drain this run ended; tells when the drain can go. */
export const LEGACY_WSL_AUTH_DRAIN_OUTCOMES = ['nothing', 'drained', 'deferred', 'failed'] as const
export type LegacyWslAuthDrainOutcome = (typeof LEGACY_WSL_AUTH_DRAIN_OUTCOMES)[number]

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

/** Whether the distro's last drain ended without knowing that Codex has its newest login. */
export function legacyWslAuthDrainInconclusive(distroKey: string): boolean {
  const outcome = byDistro.get(distroKey)
  return outcome === 'deferred' || outcome === 'failed'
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
