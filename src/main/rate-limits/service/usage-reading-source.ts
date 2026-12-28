/** Where an applied host-runtime Claude or Codex reading was taken. */
export type UsageReadingSource = {
  home: string
  provenance: string
  /** When Orca last redeemed a quota reset on this login. */
  redeemedAt?: number
}

type UsageTarget = { runtime: 'host' | 'wsl'; wslDistro: string | null }

export function isSameUsageTarget(left: UsageTarget, right: UsageTarget): boolean {
  return (
    left.runtime === right.runtime &&
    left.wslDistro?.toLowerCase() === right.wslDistro?.toLowerCase()
  )
}

/** The same object while unchanged: its identity is how readers see the reading's source move. */
export function nextReadingSource(
  previous: UsageReadingSource | undefined,
  target: { runtime: 'host' | 'wsl' },
  home: string | null | undefined,
  provenance: string | null
): UsageReadingSource | undefined {
  if (target.runtime !== 'host' || !home || provenance === null) {
    return undefined
  }
  return previous?.home === home && previous.provenance === provenance
    ? previous
    : { home, provenance }
}
