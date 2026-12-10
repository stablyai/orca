import { AWAKE_CLOCK_HEARTBEAT_MS, awakeNow } from './awake-clock'

/** Thrown when work outlives its awake-time limit; the message says which wait gave up. */
export class AwakeDeadlineError extends Error {}

/**
 * Settles with `work`, or rejects with `timedOut` once `limitMs` of awake time has passed. Sleep,
 * and a stall where the process did not run (a blocking keychain prompt), do not count. The work
 * keeps running; callers withdraw whatever it would still do.
 */
export function withinAwakeDeadline<T>(
  work: Promise<T>,
  limitMs: number,
  timedOut: string | (() => string)
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const startedAt = awakeNow()
    let timer: ReturnType<typeof setTimeout> | undefined
    // Sampling at the clock's own heartbeat keeps a long wait from reading as a sleep.
    const arm = (leftMs: number): void => {
      timer = setTimeout(
        () => {
          const left = limitMs - (awakeNow() - startedAt)
          if (left > 0) {
            arm(left)
          } else {
            reject(new AwakeDeadlineError(typeof timedOut === 'function' ? timedOut() : timedOut))
          }
        },
        Math.min(leftMs, AWAKE_CLOCK_HEARTBEAT_MS)
      )
      timer.unref?.()
    }
    arm(limitMs)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}
