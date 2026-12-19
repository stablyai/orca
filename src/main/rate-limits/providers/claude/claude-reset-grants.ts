import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { resolveClaudeCommandAsync } from '../../../codex-cli/command'
const KNOWN_CLAUDE_RESET_REASONS = new Set([
  'surface',
  'cli_version',
  'plan_ineligible',
  'not_eligible',
  'ineligible',
  'cooldown',
  'not_limited',
  'already_used',
  'not_next_grant',
  'expired',
  'paused',
  'unknown_grant',
  'unavailable',
  'reset_unconfirmed',
  'org_disabled',
  'feature_disabled',
  'rate_limited'
])

export function sanitizeClaudeResetReason(raw: unknown): string {
  if (typeof raw !== 'string') {
    return 'unknown'
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return 'unknown'
  }
  return KNOWN_CLAUDE_RESET_REASONS.has(trimmed) ? trimmed : 'other'
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T | null> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.resolve(null)
  }
  return new Promise<T | null>((resolve) => {
    const onAbort = (): void => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve(null)
      }
    )
  })
}

/** Reuses the per-host cached Claude CLI version probe; returns null when unknown. */
export async function resolveClaudeResetGrantCliVersion(
  cliVersion?: string | null,
  signal?: AbortSignal
): Promise<string | null> {
  return cliVersion !== undefined
    ? cliVersion?.trim() || null
    : await raceWithAbort(
        resolveClaudeCommandAsync()
          .then((command) => probeRecentClaudeCliVersion(command))
          .catch(() => null),
        signal
      )
}
