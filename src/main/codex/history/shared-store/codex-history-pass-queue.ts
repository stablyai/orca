/**
 * Runs history passes one at a time (homes merging into one store at once would race on its
 * folders). A pass a launch waits on goes ahead of queued background ones: a launch waits only
 * for its own home, not for every other account's migration queued before it.
 */
export class CodexHistoryPassQueue {
  private readonly launches: (() => Promise<void>)[] = []
  private readonly background: (() => Promise<void>)[] = []
  private running = false
  private readonly launchWaiters: (() => void)[] = []

  /** Resolves once no launch's pass waits in this queue. */
  whenNoLaunchWaiting(): Promise<void> {
    if (this.launches.length === 0) {
      return Promise.resolve()
    }
    return new Promise((resolve) => this.launchWaiters.push(resolve))
  }

  add<T>(work: () => Promise<T>, options: { forLaunch: boolean }): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job = (): Promise<void> => work().then(resolve, reject)
      ;(options.forLaunch ? this.launches : this.background).push(job)
      void this.drain()
    })
  }

  private async drain(): Promise<void> {
    if (this.running) {
      return
    }
    this.running = true
    try {
      for (
        let job = this.launches.shift() ?? this.background.shift();
        job;
        job = this.launches.shift() ?? this.background.shift()
      ) {
        await job()
        if (this.launches.length === 0) {
          for (const resume of this.launchWaiters.splice(0)) {
            resume()
          }
        }
      }
    } finally {
      this.running = false
    }
  }
}

type CodexHistoryPassOwner = {
  pass?: Promise<void>
  successor?: CodexHistoryPassOwner
}

type PassCheck = () => Promise<void>

// An ordinary waiter needs no account check. Each named start verifies itself again after the pass.
class HistoryPassWaiters {
  private readonly checks: (PassCheck | undefined)[] = []
  private readonly failures = new Map<PassCheck, unknown>()
  private closed = false

  async result(pass: Promise<void>, check: PassCheck): Promise<void> {
    await pass.catch((error: unknown) => {
      throw this.failures.get(check) ?? error
    })
    if (this.failures.has(check)) {
      throw this.failures.get(check)
    }
  }

  join(check?: PassCheck): boolean {
    if (this.closed) {
      return false
    }
    this.checks.push(check)
    return true
  }

  readonly beforePass = async (): Promise<void> => {
    for (const [index, check] of this.checks.entries()) {
      if (!check) {
        return
      }
      try {
        await check()
        return
      } catch (error) {
        this.failures.set(check, error)
        if (index === this.checks.length - 1) {
          this.closed = true
          throw error
        }
      }
    }
  }
}

/**
 * One pass per home at a time, queued per store: a request joins the pass already queued for that
 * home in that mode, unless a launch needs it and that one would wait behind others. The newest
 * request owns the home: an older pass still queued is skipped, so it can't undo a newer setting,
 * and its waiters wait for the pass that replaced it.
 */
export class CodexHistoryPassRequests {
  private readonly latest = new Map<
    string,
    { shared: boolean; forLaunch: boolean; pass: Promise<void>; waiters?: HistoryPassWaiters }
  >()
  private readonly queues = new Map<string, CodexHistoryPassQueue>()
  private readonly newest = new Map<string, CodexHistoryPassOwner>()

  /** Whether a pass for the home is queued or running. */
  has(home: string): boolean {
    return this.latest.has(home)
  }

  /** Resolves once no launch waits in `queue`; background work outside it pauses for launches. */
  whenNoLaunchWaiting(queue: string): Promise<void> {
    return this.queues.get(queue)?.whenNoLaunchWaiting() ?? Promise.resolve()
  }

  /** Runs one short background job in `queue`, outside the per-home pass bookkeeping. */
  enqueue<T>(queue: string, work: () => Promise<T>): Promise<T> {
    const passQueue = this.queues.get(queue) ?? new CodexHistoryPassQueue()
    this.queues.set(queue, passQueue)
    return passQueue.add(work, { forLaunch: false })
  }

  request(
    target: { queue: string; home: string; shared: boolean; forLaunch: boolean },
    work: (forLaunch: boolean, check?: PassCheck) => Promise<void>,
    check?: PassCheck
  ): Promise<void> {
    const { home, shared } = target
    const previous = this.latest.get(home)
    if (previous?.shared === shared && (previous.forLaunch || !target.forLaunch)) {
      if (!previous.waiters) {
        return previous.pass
      }
      if (previous.waiters.join(check)) {
        return check ? previous.waiters.result(previous.pass, check) : previous.pass
      }
    }
    // A launch waiting on the pass this one replaces keeps its priority.
    const forLaunch = target.forLaunch || previous?.forLaunch === true
    const queue = this.queues.get(target.queue) ?? new CodexHistoryPassQueue()
    this.queues.set(target.queue, queue)
    const owner: CodexHistoryPassOwner = {}
    const superseded = this.newest.get(home)
    if (superseded) {
      superseded.successor = owner
    }
    // Set before queueing: an idle queue starts the job at once.
    this.newest.set(home, owner)
    const isNewest = (): boolean => this.newest.get(home) === owner
    const waiters = check ? new HistoryPassWaiters() : undefined
    waiters?.join(check)
    const ran = queue.add(
      async () => {
        if (!isNewest()) {
          return false
        }
        await work(forLaunch, waiters?.beforePass)
        return true
      },
      { forLaunch }
    )
    // Chained outside the queue: a skipped pass waiting inside it would block the newer one.
    const pass = ran.then((done) => (done ? undefined : owner.successor?.pass))
    owner.pass = pass
    this.latest.set(home, { shared, forLaunch, pass, waiters })
    void pass
      .finally(() => {
        if (this.latest.get(home)?.pass === pass) {
          this.latest.delete(home)
        }
        if (isNewest()) {
          this.newest.delete(home)
        }
      })
      .catch(() => {})
    return waiters && check ? waiters.result(pass, check) : pass
  }
}
