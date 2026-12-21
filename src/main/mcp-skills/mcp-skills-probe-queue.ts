const MAX_CONCURRENT_PROBES = 4
const MAX_BACKGROUND_PROBES = 2

export type McpSkillsProbePriority = 'live' | 'background'

export type McpSkillsProbeHandle = {
  promote: () => void
}

type QueuedProbe = {
  priority: McpSkillsProbePriority
  promoted: boolean
  started: boolean
  admit: () => void
  promote: () => void
}

/** Bounds MCP skill probes while reserving half the slots for live chats and letting queued background probes abort. */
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
    const cleanupAbort = (): void => signal?.removeEventListener('abort', onAbort)
    const removeFrom = (queue: QueuedProbe[]): void => {
      const index = queue.indexOf(task)
      if (index !== -1) {
        queue.splice(index, 1)
      }
    }
    const onAbort = (): void => {
      if (task.started || task.promoted || task.priority !== 'background') {
        return
      }
      cleanupAbort()
      removeFrom(this.backgroundQueue)
      onWithdraw()
    }
    const task: QueuedProbe = {
      priority,
      promoted: false,
      started: false,
      promote: () => {
        if (task.started || task.promoted || task.priority !== 'background') {
          return
        }
        task.promoted = true
        task.priority = 'live'
        cleanupAbort()
        removeFrom(this.backgroundQueue)
        this.liveQueue.push(task)
        this.drain()
      },
      admit: () => {
        if (task.started) {
          return
        }
        task.started = true
        cleanupAbort()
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
    if (priority === 'background' && signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }
    if (priority === 'live') {
      this.liveQueue.push(task)
    } else {
      this.backgroundQueue.push(task)
    }
    this.drain()
    return { promote: task.promote }
  }

  private drain(): void {
    while (
      this.liveQueue.length > 0 &&
      this.activeLiveProbes + this.activeBackgroundProbes < MAX_CONCURRENT_PROBES
    ) {
      this.liveQueue.shift()!.admit()
    }
    while (
      this.liveQueue.length === 0 &&
      this.backgroundQueue.length > 0 &&
      this.activeLiveProbes + this.activeBackgroundProbes < MAX_CONCURRENT_PROBES &&
      this.activeBackgroundProbes < MAX_BACKGROUND_PROBES
    ) {
      this.backgroundQueue.shift()!.admit()
    }
  }
}
