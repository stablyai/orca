const MAX_LIVE_PROBES = 4
const MAX_BACKGROUND_PROBES = 2

export type McpSkillsProbePriority = 'live' | 'background'

export type McpSkillsProbeHandle = {
  promote: () => void
  addBackgroundCaller: (signal?: AbortSignal) => void
}

type QueuedProbe = {
  priority: McpSkillsProbePriority
  promoted: boolean
  started: boolean
  admit: () => void
  promote: () => void
  addBackgroundCaller: (signal?: AbortSignal) => void
}

/** Resolves promptly with `fallback` when a background caller aborts without cancelling shared work. */
export function raceBackgroundAbort<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  fallback: T
): Promise<T> {
  if (!signal) {
    return work
  }
  if (signal.aborted) {
    return Promise.resolve(fallback)
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => resolve(fallback)
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

/** Bounds MCP skill probes while keeping live capacity isolated and ref-counting shared background callers. */
export class McpSkillsProbeQueue {
  private activeLiveProbes = 0
  private activeBackgroundProbes = 0
  private readonly liveQueue: QueuedProbe[] = []
  private readonly backgroundQueue: QueuedProbe[] = []

  enqueue(input: {
    priority: McpSkillsProbePriority
    signal?: AbortSignal
    run: () => Promise<void>
    onWithdraw: () => void
  }): McpSkillsProbeHandle {
    const { priority, signal, run, onWithdraw } = input
    let activeBackgroundCallers = 0
    let withdrawn = false
    const cleanups: (() => void)[] = []
    const cleanupAll = (): void => {
      for (const cleanup of cleanups.splice(0)) {
        cleanup()
      }
    }
    const removeFrom = (queue: QueuedProbe[]): void => {
      const index = queue.indexOf(task)
      if (index !== -1) {
        queue.splice(index, 1)
      }
    }
    const addBackgroundCaller = (callerSignal?: AbortSignal): void => {
      if (task.started || task.promoted || withdrawn || callerSignal?.aborted) {
        return
      }
      activeBackgroundCallers += 1
      if (!callerSignal) {
        return
      }
      let detached = false
      const detach = (): void => {
        if (detached) {
          return
        }
        detached = true
        callerSignal.removeEventListener('abort', onCallerAbort)
      }
      const onCallerAbort = (): void => {
        if (
          detached ||
          task.started ||
          task.promoted ||
          withdrawn ||
          task.priority !== 'background'
        ) {
          return
        }
        detach()
        activeBackgroundCallers -= 1
        if (activeBackgroundCallers === 0) {
          withdrawn = true
          cleanupAll()
          removeFrom(this.backgroundQueue)
          onWithdraw()
        }
      }
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
      cleanups.push(detach)
    }
    const task: QueuedProbe = {
      priority,
      promoted: false,
      started: false,
      addBackgroundCaller,
      promote: () => {
        if (task.started || task.promoted || withdrawn || task.priority !== 'background') {
          return
        }
        task.promoted = true
        task.priority = 'live'
        cleanupAll()
        removeFrom(this.backgroundQueue)
        this.liveQueue.push(task)
        this.drain()
      },
      admit: () => {
        if (task.started || withdrawn) {
          return
        }
        task.started = true
        cleanupAll()
        const isLive = task.priority === 'live'
        if (isLive) {
          this.activeLiveProbes += 1
        } else {
          this.activeBackgroundProbes += 1
        }
        // Invoke `run` synchronously on admission so callers observe slot acquisition immediately.
        let execution: Promise<void>
        try {
          execution = run()
        } catch (error) {
          execution = Promise.reject(error)
        }
        void execution.finally(() => {
          if (isLive) {
            this.activeLiveProbes -= 1
          } else {
            this.activeBackgroundProbes -= 1
          }
          this.drain()
        })
      }
    }
    if (priority === 'live') {
      this.liveQueue.push(task)
    } else {
      addBackgroundCaller(signal)
      if (activeBackgroundCallers === 0) {
        withdrawn = true
        onWithdraw()
        return { promote: task.promote, addBackgroundCaller }
      }
      this.backgroundQueue.push(task)
    }
    this.drain()
    return { promote: task.promote, addBackgroundCaller }
  }

  private drain(): void {
    // Slow background probes never occupy the full live budget.
    while (this.liveQueue.length > 0 && this.activeLiveProbes < MAX_LIVE_PROBES) {
      this.liveQueue.shift()!.admit()
    }
    while (
      this.liveQueue.length === 0 &&
      this.backgroundQueue.length > 0 &&
      this.activeBackgroundProbes < MAX_BACKGROUND_PROBES &&
      this.activeLiveProbes + this.activeBackgroundProbes < MAX_LIVE_PROBES
    ) {
      this.backgroundQueue.shift()!.admit()
    }
  }
}
