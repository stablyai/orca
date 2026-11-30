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
}): {
  probe: NonNullable<ClaudeCliFlagSupport['probeSideload']>
  isFresh: NonNullable<ClaudeCliFlagSupport['sideloadProbeFresh']>
} {
  const checked = new Map<string, { fact: ClaudeCliFlagFact; expiresAt: number }>()
  const running = new Map<
    string,
    { promise: Promise<ClaudeCliFlagFact>; started: boolean; isCurrent?: () => boolean }
  >()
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
  // Drop invalidated queued entries before admission so obsolete work never starves a live check.
  const pruneInvalidated = (): void => {
    for (const [key, entry] of running) {
      if (!entry.started && entry.isCurrent?.() === false) {
        running.delete(key)
      }
    }
  }
  const isFresh: NonNullable<ClaudeCliFlagSupport['sideloadProbeFresh']> = (launch) => {
    if (deps.refused(launch)) {
      return true
    }
    const account = deps.accountKey(launch)
    const known = checked.get(account)
    if (known && deps.now() < known.expiresAt) {
      return true
    }
    pruneInvalidated()
    return running.has(account)
  }
  const probe: NonNullable<ClaudeCliFlagSupport['probeSideload']> = async (
    launch,
    run,
    isCurrent
  ) => {
    if (isCurrent?.() === false) {
      return 'unknown'
    }
    if (deps.refused(launch)) {
      return 'unsupported'
    }
    const account = deps.accountKey(launch)
    const known = checked.get(account)
    if (known && deps.now() < known.expiresAt) {
      return known.fact
    }
    pruneInvalidated()
    // Launches never wait on the check; the running one updates the cache for later launches.
    if (running.has(account)) {
      return 'unknown'
    }
    // Background preparation is optional; a later launch can retry admission after this burst.
    if (running.size >= MAX_CONFIGS || recentStarts() + running.size >= STARTS_PER_WINDOW) {
      return 'unknown'
    }
    const entry: {
      promise: Promise<ClaudeCliFlagFact>
      started: boolean
      isCurrent?: () => boolean
    } = {
      promise: Promise.resolve('unknown'),
      started: false,
      isCurrent
    }
    const pending = (async (): Promise<ClaudeCliFlagFact> => {
      const release = await slots.acquire(0)
      const mine: { at: number; done: boolean }[] = []
      const start = (): boolean => {
        if (recentStarts() >= STARTS_PER_WINDOW) {
          return false
        }
        const stamp = { at: deps.now(), done: false }
        starts.push(stamp)
        mine.push(stamp)
        return true
      }
      let fact: ClaudeCliFlagFact = 'unknown'
      let checkedAccount = false
      let trustMs = deps.ttlMs
      try {
        if (isCurrent?.() === false) {
          return fact
        }
        entry.started = true
        if (deps.refused(launch)) {
          fact = 'unsupported'
          return fact
        }
        const result = await run(start)
        if (result.retryAfterMs !== undefined) {
          checkedAccount = true
          trustMs = Math.min(result.retryAfterMs, deps.ttlMs)
          return fact
        }
        checkedAccount = !result.skipped
        trustMs = result.timedOut ? Math.min(TIMED_OUT_RETRY_MS, deps.ttlMs) : deps.ttlMs
        if (!result.timedOut && !result.skipped) {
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
        if (running.get(account) === entry) {
          running.delete(account)
        }
        for (const stamp of mine) {
          stamp.at = deps.now()
          stamp.done = true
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
    entry.promise = pending
    running.set(account, entry)
    return pending
  }
  return { probe, isFresh }
}
