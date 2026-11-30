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
// Caps subprocess starts (retries included) in any rolling window, so folder churn can't run one per launch.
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
  // An attempt's slot lasts until 30 s after it finishes, since its process may start late (cold WSL).
  const starts: { at: number; done: boolean }[] = []
  const recentStarts = (): number => {
    const cutoff = deps.now() - START_WINDOW_MS
    for (let index = starts.length - 1; index >= 0; index--) {
      if (starts[index].done && starts[index].at <= cutoff) {
        starts.splice(index, 1)
      }
    }
    return starts.length
  }
  return async (launch, run) => {
    if (deps.refused(launch)) {
      return 'unsupported'
    }
    const account = deps.accountKey(launch)
    const known = checked.get(account)
    if (known && deps.now() < known.expiresAt) {
      return known.fact
    }
    // Launches never wait on the check; the running one updates the cache for later launches.
    if (running.has(account)) {
      return 'unknown'
    }
    // Background preparation is optional; a later launch can retry admission after this burst.
    if (running.size >= MAX_CONFIGS || recentStarts() + running.size >= STARTS_PER_WINDOW) {
      return 'unknown'
    }
    const pending = (async (): Promise<ClaudeCliFlagFact> => {
      const release = await slots.acquire(0)
      const mine: { at: number; done: boolean }[] = []
      const start = (): boolean => {
        if (recentStarts() >= STARTS_PER_WINDOW) {
          return false
        }
        const entry = { at: deps.now(), done: false }
        starts.push(entry)
        mine.push(entry)
        return true
      }
      let fact: ClaudeCliFlagFact = 'unknown'
      let checkedAccount = false
      let trustMs = deps.ttlMs
      try {
        if (deps.refused(launch)) {
          fact = 'unsupported'
          return fact
        }
        const result = await run(start)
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
        for (const entry of mine) {
          entry.at = deps.now()
          entry.done = true
        }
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
