import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import type {
  ClaudeCliFlagFact,
  ClaudeCliFlagSupport,
  ClaudeCliLaunch
} from './claude-cli-flag-support'

const MAX_CONFIGS = 32
// Completed facts are tiny; keep many so folder churn never re-runs settled checks.
const MAX_CHECKED = 256
// A slow machine's timeout is retried soon rather than trusted for a full refusal window.
const TIMED_OUT_RETRY_MS = 30_000
// Caps total subprocess starts, so cycling many folders can't run one check per launch.
const STARTS_PER_WINDOW = 64
const START_WINDOW_MS = 30_000

export function createClaudeSideloadProbe(deps: {
  accountKey: (launch: ClaudeCliLaunch) => string
  refused: (launch: ClaudeCliLaunch) => boolean
  remember: (launch: ClaudeCliLaunch, error: Error) => Promise<void>
  /** Clears a remembered plugin refusal once a probe proves the policy allows it again. */
  forget: (launch: ClaudeCliLaunch) => void
  now: () => number
  /** Facts are re-checked after this, matching how long a refusal is trusted. */
  ttlMs: number
}): NonNullable<ClaudeCliFlagSupport['probeSideload']> {
  const checked = new Map<string, { fact: ClaudeCliFlagFact; expiresAt: number }>()
  const running = new Map<string, Promise<ClaudeCliFlagFact>>()
  const slots = new PrioritySemaphore(2)
  const starts: number[] = []
  return async (launch, run) => {
    if (deps.refused(launch)) {
      return 'unsupported'
    }
    const account = deps.accountKey(launch)
    const known = checked.get(account)
    if (known && deps.now() < known.expiresAt) {
      return known.fact
    }
    const existing = running.get(account)
    if (existing) {
      return existing
    }
    // Background preparation is optional; a later launch can retry admission after this burst.
    const now = deps.now()
    while (starts.length > 0 && starts[0] <= now - START_WINDOW_MS) {
      starts.shift()
    }
    if (running.size >= MAX_CONFIGS || starts.length >= STARTS_PER_WINDOW) {
      return 'unknown'
    }
    starts.push(now)
    const pending = (async (): Promise<ClaudeCliFlagFact> => {
      const release = await slots.acquire(0)
      let fact: ClaudeCliFlagFact = 'unknown'
      let checkedAccount = false
      let trustMs = deps.ttlMs
      try {
        if (deps.refused(launch)) {
          fact = 'unsupported'
          return fact
        }
        const result = await run()
        checkedAccount = !result.skipped
        trustMs = result.timedOut ? Math.min(TIMED_OUT_RETRY_MS, deps.ttlMs) : deps.ttlMs
        if (!result.timedOut) {
          await deps.remember(launch, new Error(`${result.stderr}\n${result.stdout}`))
          if (deps.refused(launch)) {
            fact = 'unsupported'
          } else if (
            result.code !== 0 &&
            result.stderr.includes(
              'Input must be provided either through stdin or as a prompt argument when using --print'
            )
          ) {
            fact = 'supported'
            deps.forget(launch)
          }
        }
        return fact
      } catch {
        return fact
      } finally {
        release()
        running.delete(account)
        if (checkedAccount) {
          checked.delete(account)
          checked.set(account, { fact, expiresAt: deps.now() + trustMs })
          for (const stale of checked.keys()) {
            if (checked.size <= MAX_CHECKED) {
              break
            }
            checked.delete(stale)
          }
        }
      }
    })()
    running.set(account, pending)
    return pending
  }
}
