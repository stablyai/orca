export type Raced<T> = { done: true; value: T } | { done: true; error: unknown } | { done: false }

export type SignalSource = {
  on: (listener: () => void) => void
  off: (listener: () => void) => void
}

export const PROCESS_SIGINT: SignalSource = {
  on: (listener) => process.on('SIGINT', listener),
  off: (listener) => process.off('SIGINT', listener)
}

/**
 * Ctrl-C for a command whose RPCs cannot be aborted: each await races the signal, so a pending
 * call is abandoned instead of holding the run until the client's request timer fires.
 */
export class ReleaseStuckInterrupt {
  private presses = 0
  private readonly waiters = new Set<() => void>()
  private readonly listener = () => {
    this.presses += 1
    for (const wake of this.waiters) {
      wake()
    }
  }

  constructor(private readonly signals: SignalSource) {
    signals.on(this.listener)
  }

  get interrupted(): boolean {
    return this.presses > 0
  }

  dispose(): void {
    this.signals.off(this.listener)
  }

  /** Grace applies only to the first press; a second press abandons at once. */
  async race<T>(promise: Promise<T>, graceMs: number): Promise<Raced<T>> {
    const settled: Promise<Raced<T>> = promise.then(
      (value) => ({ done: true, value }),
      (error: unknown) => ({ done: true, error })
    )
    if (this.presses > 1 || (this.presses === 1 && graceMs === 0)) {
      return { done: false }
    }
    let wake = () => {}
    const pressed = new Promise<void>((resolve) => {
      wake = resolve
      this.waiters.add(resolve)
    })
    try {
      if (this.presses === 0) {
        const first = await Promise.race([settled, pressed.then(() => null)])
        if (first) {
          return first
        }
        if (graceMs === 0 || this.presses > 1) {
          return { done: false }
        }
      }
      this.waiters.delete(wake)
      return await this.raceGrace(settled, graceMs)
    } finally {
      this.waiters.delete(wake)
    }
  }

  private async raceGrace<T>(settled: Promise<Raced<T>>, graceMs: number): Promise<Raced<T>> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let wake = () => {}
    const gaveUp = new Promise<{ done: false }>((resolve) => {
      timer = setTimeout(() => resolve({ done: false }), graceMs)
      wake = () => resolve({ done: false })
      this.waiters.add(wake)
    })
    try {
      return await Promise.race([settled, gaveUp])
    } finally {
      clearTimeout(timer)
      this.waiters.delete(wake)
    }
  }
}
