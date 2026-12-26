export type ConnectionWait = {
  // Waits ahead of everything not marked first.
  first?: boolean
  // Applied to each of the two queues separately.
  maxWaiting: number
  maxWaitMs: number
  onFull: () => Error
  onTimeout: () => Error
}

// At most `capacity` operations run; the rest wait in arrival order.
export class ConnectionGate {
  private active = 0
  private readonly waitingFirst = new Set<() => void>()
  private readonly waiting = new Set<() => void>()

  constructor(private readonly capacity: number) {}

  async run<T>(operation: () => Promise<T>, wait?: ConnectionWait): Promise<T> {
    if (this.active < this.capacity) {
      this.active++
    } else {
      await this.waitForTurn(wait)
    }
    try {
      return await operation()
    } finally {
      this.release()
    }
  }

  private async waitForTurn(wait?: ConnectionWait): Promise<void> {
    const queue = wait?.first ? this.waitingFirst : this.waiting
    if (wait && queue.size >= wait.maxWaiting) {
      throw wait.onFull()
    }
    await new Promise<void>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined
      const admit = (): void => {
        clearTimeout(timer)
        resolve()
      }
      queue.add(admit)
      if (wait) {
        timer = setTimeout(() => {
          queue.delete(admit)
          reject(wait.onTimeout())
        }, wait.maxWaitMs)
      }
    })
  }

  // Hands the slot straight to the next waiter, so a new arrival cannot overtake it.
  private release(): void {
    const queue = this.waitingFirst.size > 0 ? this.waitingFirst : this.waiting
    const [next] = queue
    if (next) {
      queue.delete(next)
      next()
    } else {
      this.active--
    }
  }
}
