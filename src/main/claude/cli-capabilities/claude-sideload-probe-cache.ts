import type { ClaudeAccountLaunch } from './claude-account-refusals'
import type {
  ClaudeCliFlagFact,
  ClaudeCliFlagSupport,
  ClaudeCliLaunch
} from './claude-cli-flag-support'

const MAX_CONCURRENT = 2
const MAX_CONFIGS = 32
// Completed facts are tiny; keep many so folder churn never re-runs settled checks.
const MAX_CHECKED = 256
// A slow machine's timeout is retried soon rather than trusted for a full refusal window.
const TIMED_OUT_RETRY_MS = 30_000
// Caps subprocess starts (retries included) in any rolling window, so folder churn can't run one per launch.
const STARTS_PER_WINDOW = 64
const START_WINDOW_MS = 30_000

type ProbeRunner = Parameters<NonNullable<ClaudeCliFlagSupport['probeSideload']>>[1]

type QueuedProbe = {
  account: string
  launch: ClaudeCliLaunch
  run: ProbeRunner
  isCurrent?: () => boolean
  resolve: (fact: ClaudeCliFlagFact) => void
}

type ActiveProbe = {
  controller: AbortController
  isCurrent?: () => boolean
  settled: Promise<void>
}

export function createClaudeSideloadProbe(deps: {
  accountKey: (launch: ClaudeAccountLaunch) => string
  refused: (launch: ClaudeAccountLaunch) => boolean
  remember: (launch: ClaudeCliLaunch, error: Error) => Promise<void>
  /** Clears a remembered plugin refusal once a probe proves the policy allows it again. */
  forget: (launch: ClaudeCliLaunch) => void
  now: () => number
  /** Facts are re-checked after this, matching how long a refusal is trusted. */
  ttlMs: number
}): {
  probe: NonNullable<ClaudeCliFlagSupport['probeSideload']>
  isFresh: NonNullable<ClaudeCliFlagSupport['sideloadProbeFresh']>
  cancelAccount: (launch: ClaudeAccountLaunch) => Promise<void>
  pruneInvalidated: () => void
} {
  const checked = new Map<string, { fact: ClaudeCliFlagFact; expiresAt: number }>()
  // Single owner of concurrency and waiting probes: active stays charged until settled; queued is FIFO.
  const active = new Map<string, ActiveProbe>()
  const queued = new Map<string, QueuedProbe>()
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

  // Truly remove and settle invalidated queued items, and abort invalidated active probes.
  const pruneInvalidated = (): void => {
    for (const [key, item] of queued) {
      if (item.isCurrent?.() === false) {
        queued.delete(key)
        item.resolve('unknown')
      } else if (deps.refused(item.launch)) {
        queued.delete(key)
        item.resolve('unsupported')
      }
    }
    for (const entry of active.values()) {
      if (entry.isCurrent?.() === false && !entry.controller.signal.aborted) {
        entry.controller.abort()
      }
    }
  }

  const startItem = (item: QueuedProbe): void => {
    const controller = new AbortController()
    const done = Promise.withResolvers<void>()
    active.set(item.account, { controller, isCurrent: item.isCurrent, settled: done.promise })
    void (async (): Promise<void> => {
      const mine: { at: number; done: boolean }[] = []
      const start = (): boolean => {
        if (controller.signal.aborted || recentStarts() >= STARTS_PER_WINDOW) {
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
        if (item.isCurrent?.() === false || controller.signal.aborted) {
          return
        }
        if (deps.refused(item.launch)) {
          fact = 'unsupported'
          return
        }
        const result = await item.run(start, controller.signal)
        if (controller.signal.aborted) {
          return
        }
        if (result.retryAfterMs !== undefined) {
          checkedAccount = true
          trustMs = Math.min(result.retryAfterMs, deps.ttlMs)
          return
        }
        checkedAccount = !result.skipped
        trustMs = result.timedOut ? Math.min(TIMED_OUT_RETRY_MS, deps.ttlMs) : deps.ttlMs
        if (!result.timedOut && !result.skipped) {
          await deps.remember(item.launch, new Error(`${result.stderr}\n${result.stdout}`))
          if (deps.refused(item.launch)) {
            fact = 'unsupported'
          } else if (
            result.code !== 0 &&
            result.stderr.includes(
              'Input must be provided either through stdin or as a prompt argument when using --print'
            )
          ) {
            fact = 'supported'
            deps.forget(item.launch)
          }
        }
      } catch {
        fact = 'unknown'
      } finally {
        active.delete(item.account)
        for (const stamp of mine) {
          stamp.at = deps.now()
          stamp.done = true
        }
        if (checkedAccount) {
          checked.delete(item.account)
          checked.set(item.account, { fact, expiresAt: deps.now() + trustMs })
          for (const stale of checked.keys()) {
            if (checked.size <= MAX_CHECKED) {
              break
            }
            checked.delete(stale)
          }
        }
        item.resolve(fact)
        done.resolve()
        consume()
      }
    })()
  }

  const consume = (): void => {
    while (active.size < MAX_CONCURRENT && queued.size > 0) {
      const next = queued.entries().next().value
      if (!next) {
        break
      }
      const [key, item] = next
      queued.delete(key)
      if (item.isCurrent?.() === false) {
        item.resolve('unknown')
        continue
      }
      if (deps.refused(item.launch)) {
        item.resolve('unsupported')
        continue
      }
      startItem(item)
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
    return active.has(account) || queued.has(account)
  }

  const cancelAccount = async (launch: ClaudeAccountLaunch): Promise<void> => {
    const account = deps.accountKey(launch)
    checked.delete(account)
    const item = queued.get(account)
    if (item) {
      queued.delete(account)
      item.resolve('unknown')
    }
    const running = active.get(account)
    if (running) {
      if (!running.controller.signal.aborted) {
        running.controller.abort()
      }
      await running.settled
    }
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
    // Launches never wait on the check; the active or queued one updates the cache for later launches.
    if (active.has(account) || queued.has(account)) {
      return 'unknown'
    }
    const admitted = active.size + queued.size
    // Background preparation is optional; a later launch can retry admission after this burst.
    if (admitted >= MAX_CONFIGS || recentStarts() + admitted >= STARTS_PER_WINDOW) {
      return 'unknown'
    }
    return new Promise<ClaudeCliFlagFact>((resolve) => {
      queued.set(account, { account, launch, run, isCurrent, resolve })
      consume()
    })
  }

  return { probe, isFresh, cancelAccount, pruneInvalidated }
}
