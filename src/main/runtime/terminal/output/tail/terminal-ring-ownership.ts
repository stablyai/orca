import type { TerminalLineRing } from './terminal-line-ring'

export type TerminalLineRingOwner = {
  readonly tailBuffer?: TerminalLineRing
  readonly tailTranscriptBuffer?: TerminalLineRing
}

const ALIASING_WARN_INTERVAL_MS = 60_000

let aliasingModeOverride: string | null = null
let lastAliasingWarnAtMs = Number.NEGATIVE_INFINITY

function isStrictAliasingMode(): boolean {
  const mode = aliasingModeOverride ?? process.env.NODE_ENV
  if (mode !== undefined) {
    return mode === 'test' || mode === 'e2e' || mode === 'development'
  }
  return (
    process.env.VITEST === 'true' ||
    process.env.ORCA_E2E_HEADLESS === '1' ||
    process.env.ORCA_E2E_HEADFUL === '1'
  )
}

/**
 * In test/e2e/dev builds, fail loudly on aliased TerminalLineRing writes.
 * In production, rate-limit a diagnostic warning and let the caller detach via clone.
 */
export function handleAliasedTerminalLineRingWrite(): void {
  if (isStrictAliasingMode()) {
    throw new Error(
      'Aliased TerminalLineRing mutation: detach shared ring before mutating under another record'
    )
  }
  const now = Date.now()
  if (now - lastAliasingWarnAtMs >= ALIASING_WARN_INTERVAL_MS) {
    lastAliasingWarnAtMs = now
    console.warn(
      '[terminal] detached aliased TerminalLineRing before write; caller mutated a shared tail ring without detaching'
    )
  }
}

/** Test-only: override the build mode and reset the warning rate limiter. */
export function setTerminalLineRingAliasingModeForTest(mode: string | null): void {
  aliasingModeOverride = mode
  lastAliasingWarnAtMs = Number.NEGATIVE_INFINITY
}
