import {
  sessionWorkerIsRunning,
  sessionWorkerIsWorking
} from '../../shared/orchestration-session-workers'
import type { SessionWorkerActivityFacts as WorkerFact } from '../runtime/rpc/methods/orchestration/worker/connector-worker-activity'

export type ConversationWorkerActivity = 'working' | 'unverifiable' | 'idle' | 'none'
export type WorkerSignal = `session:${string}` | `bot:${string}` | `host:${string}`
export type WorkerSurface = `chat:${string}` | `pane:${string}` | `pty:${string}` | `host:${string}`

export type WorkerSubscriptions = {
  subscribe?: (wake: (key: WorkerSignal) => void) => () => void
  watchSurface?: (surface: WorkerSurface, wake: () => void) => () => void
}

export type ConversationWorkersHost = WorkerSubscriptions & {
  read: (sessionIds: readonly string[]) => Promise<ReadonlyMap<string, readonly WorkerFact[]>>
}

export type WorkerReading = {
  activity: ConversationWorkerActivity
  watches: ReadonlySet<WorkerSignal | WorkerSurface>
  needsRemotePoll: boolean
  statusExpiresAt: number | null
}
export type ConversationWorkerAnswer = WorkerReading | 'unread'

export function workerReadingOf(workers: readonly WorkerFact[]): WorkerReading {
  const open = workers.filter(sessionWorkerIsRunning)
  const watches = new Set<WorkerSignal | WorkerSurface>()
  let statusExpiresAt = Infinity
  for (const worker of open) {
    if (worker.remoteHostId) {
      watches.add(`host:${worker.remoteHostId}`)
    }
    if (worker.chatSessionId) {
      watches.add(`chat:${worker.chatSessionId}`)
    } else if (worker.paneKey) {
      watches.add(`pane:${worker.paneKey}`)
    }
    if (worker.ptyId) {
      watches.add(`pty:${worker.ptyId}`)
    }
    statusExpiresAt = Math.min(statusExpiresAt, worker.statusExpiresAt ?? Infinity)
  }
  return {
    activity: open.some(sessionWorkerIsWorking)
      ? 'working'
      : open.some((worker) => worker.state === 'unverifiable')
        ? 'unverifiable'
        : open.length
          ? 'idle'
          : 'none',
    watches,
    needsRemotePoll: open.some((worker) => worker.needsRemotePoll),
    statusExpiresAt: Number.isFinite(statusExpiresAt) ? statusExpiresAt : null
  }
}

type Watch = WorkerSignal | WorkerSurface

export class WorkerWatchIndex {
  private readonly byKey = new Map<Watch, { panes: Set<string>; stop?: () => void }>()

  constructor(
    private readonly subscribe: WorkerSubscriptions['watchSurface'],
    private readonly wake: (key: Watch) => void
  ) {}

  panes(key: Watch): ReadonlySet<string> | undefined {
    return this.byKey.get(key)?.panes
  }

  update(pane: string, before: ReadonlySet<Watch>, after: ReadonlySet<Watch>): boolean {
    let addedSurface = false
    for (const key of before.difference(after)) {
      const entry = this.byKey.get(key)
      if (entry?.panes.delete(pane) && !entry.panes.size) {
        this.byKey.delete(key)
        entry.stop?.()
      }
    }
    for (const key of after.difference(before)) {
      const surface = isSurface(key)
      addedSurface ||= surface
      const entry = this.byKey.get(key)
      if (entry) {
        entry.panes.add(pane)
        continue
      }
      this.byKey.set(key, {
        panes: new Set([pane]),
        ...(surface ? { stop: this.subscribe?.(key, () => this.wake(key)) } : {})
      })
    }
    return addedSurface
  }

  clear(): void {
    this.byKey.forEach(({ stop }) => stop?.())
    this.byKey.clear()
  }
}

function isSurface(key: Watch): key is WorkerSurface {
  return !key.startsWith('session:') && !key.startsWith('bot:')
}
