import { setTimeout as delay } from 'node:timers/promises'
import { runWslProcess, type WslResult } from './wsl-runner'

const STARTED_LINE = 'ORCA_WSL_STEP_STARTED\n'
// The slow starts reported in #53572 take about 30 s per wsl.exe.
const START_LIMIT_MS = 45_000

/** Called once the start is slow; `cancel` leaves the wait. The returned function runs when it ends and may throw to refuse. */
export type SlowWslStartWaiter = (cancel: (reason: Error) => void) => () => void

/**
 * Lets shared WSL work outwait a slow WSL start while someone is there to wait for it. With no
 * waiter every step keeps its own limit, start included.
 */
export class WslSlowStartWait {
  slow = false
  /** Ended because every waiter left: a new one needs its own. */
  gaveUp = false
  /** The running step's reaction to its last waiter leaving. */
  onAbandoned: (() => void) | null = null
  private readonly waiters = new Set<() => void>()
  private readonly wentSlow = Promise.withResolvers<void>()

  get abandoned(): boolean {
    return this.slow && this.waiters.size === 0
  }

  /** Asked when a step reaches its limit: whether to go on waiting. */
  outwait(): boolean {
    if (this.waiters.size === 0) {
      return false
    }
    if (!this.slow) {
      this.slow = true
      this.wentSlow.resolve()
      this.waiters.forEach((begin) => begin())
    }
    return this.waiters.size > 0
  }

  /** Follow `work`; without a waiter, give a slow start no more than `patienceMs`. */
  async join<T>(
    work: Promise<T>,
    waiter: SlowWslStartWaiter | undefined,
    patienceMs: number,
    tooSlow: () => Error
  ): Promise<T> {
    if (!waiter) {
      const patience = delay(patienceMs, undefined, { ref: false })
      const giveUp = Promise.all([patience, this.wentSlow.promise]).then((): never => {
        throw tooSlow()
      })
      return Promise.race([work, giveUp])
    }
    const left = Promise.withResolvers<never>()
    let end = (): void => {}
    const leave = (): void => {
      if (this.waiters.delete(begin) && this.waiters.size === 0) {
        this.onAbandoned?.()
      }
    }
    const begin = (): void => {
      end = waiter((reason) => {
        left.reject(reason)
        leave()
      })
    }
    this.waiters.add(begin)
    if (this.slow) {
      begin()
    }
    try {
      return await Promise.race([work, left.promise])
    } finally {
      leave()
      end()
    }
  }
}

/** Run a guest script; with `wait`, a slow WSL start is waited out and the script then gets `timeoutMs`. */
export async function runWslStep({
  wait,
  ...step
}: {
  distro: string
  script: string
  args: readonly string[]
  timeoutMs: number
  maxOutputBytes: number
  wait: WslSlowStartWait | undefined
}): Promise<WslResult> {
  if (!wait) {
    return runWslProcess({ ...step, loginPath: 'none' })
  }
  if (wait.abandoned) {
    wait.gaveUp = true
    return { environmentResolved: true, code: null, stdout: '', stderr: '', timedOut: true }
  }
  const controller = new AbortController()
  const limitAt = performance.now() + step.timeoutMs
  let startedAt: number | null = null
  let timedOut = false
  let pastLimit = false
  let head = ''
  const expire = (): void => {
    timedOut = true
    controller.abort()
  }
  const extraStartMs = Math.max(0, START_LIMIT_MS - step.timeoutMs)
  const atLimit = (): void => {
    const startedInTime = !pastLimit && startedAt !== null && startedAt <= limitAt
    if (startedInTime || !wait.outwait()) {
      return expire()
    }
    pastLimit = true
    timer = setTimeout(expire, startedAt === null ? extraStartMs : step.timeoutMs)
  }
  let timer = setTimeout(atLimit, step.timeoutMs)
  wait.onAbandoned = () => {
    if (wait.slow && startedAt === null) {
      wait.gaveUp = true
      expire()
    }
  }
  try {
    const result = await runWslProcess({
      ...step,
      script: `printf '${STARTED_LINE.trimEnd()}\\n' >&2\n${step.script}`,
      loginPath: 'none',
      timeoutMs: 2 * step.timeoutMs + extraStartMs + 5_000,
      signal: controller.signal,
      onStderr: (chunk) => {
        if (startedAt !== null || timedOut) {
          return
        }
        head += chunk.toString()
        if (!head.includes(STARTED_LINE)) {
          return
        }
        startedAt = performance.now()
        // Not only from the timer: a busy event loop can deliver this line first.
        if (pastLimit || startedAt > limitAt) {
          clearTimeout(timer)
          atLimit()
        }
      }
    })
    return {
      ...result,
      stderr: result.stderr.replace(STARTED_LINE, ''),
      timedOut: timedOut || result.timedOut
    }
  } finally {
    clearTimeout(timer)
    wait.onAbandoned = null
  }
}
