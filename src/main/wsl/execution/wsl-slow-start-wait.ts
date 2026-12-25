import { runWslProcess, type WslResult } from './wsl-runner'

const STARTED_LINE = 'ORCA_WSL_STEP_STARTED\n'
// On top of the step's own limit. The slow starts reported in #53572 take about 30 s per wsl.exe.
const EXTRA_START_MS = 40_000

/** Called once the start is slow; `cancel` leaves the wait, and the returned function runs when it ends. */
export type SlowWslStartWaiter = (cancel: (reason: Error) => void) => () => void

/**
 * Lets shared WSL work outwait a slow WSL start while someone is there to wait for it. With no
 * waiter every step keeps its own limit, start included.
 */
export class WslSlowStartWait {
  slow = false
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

  /** Follow `work`; without a waiter, fail with `tooSlow` as soon as the start is slow. */
  async join<T>(
    work: Promise<T>,
    waiter: SlowWslStartWaiter | undefined,
    tooSlow: () => Error
  ): Promise<T> {
    if (!waiter) {
      const giveUp = this.wentSlow.promise.then((): never => {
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
      end()
      leave()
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
  const controller = new AbortController()
  const askedAt = performance.now()
  let startedAt: number | null = null
  let timedOut = false
  let head = ''
  const expire = (): void => {
    timedOut = true
    controller.abort()
  }
  let timer = setTimeout(() => {
    if (!wait.outwait()) {
      return expire()
    }
    if (startedAt !== null) {
      timer = setTimeout(expire, startedAt - askedAt)
      return
    }
    timer = setTimeout(expire, EXTRA_START_MS)
    wait.onAbandoned = () => startedAt === null && expire()
  }, step.timeoutMs)
  try {
    const result = await runWslProcess({
      ...step,
      script: `printf '${STARTED_LINE.trimEnd()}\\n' >&2\n${step.script}`,
      loginPath: 'none',
      timeoutMs: 2 * step.timeoutMs + EXTRA_START_MS + 5_000,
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
        if (startedAt - askedAt > step.timeoutMs) {
          clearTimeout(timer)
          timer = setTimeout(expire, step.timeoutMs)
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
