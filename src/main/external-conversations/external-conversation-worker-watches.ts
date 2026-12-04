import {
  sessionWorkerIsRunning,
  sessionWorkerIsWorking
} from '../../shared/orchestration-session-workers'
import type { SessionWorkerActivityFacts as WorkerFact } from '../runtime/rpc/methods/orchestration/worker/connector-worker-activity'

export type ConversationWorkerActivity = 'working' | 'unverifiable' | 'idle' | 'none'
export type WorkerSignal = `session:${string}` | `bot:${string}` | `host:${string}`
export type WorkerSurface = `chat:${string}` | `pane:${string}` | `pty:${string}`

export type WorkerSubscriptions = {
  subscribe?: (wake: (key: WorkerSignal | 'bots') => void) => () => void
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

type Watch = WorkerSignal | WorkerSurface | 'bots'

/** Only the first owner of a surface installs its listener. */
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
    for (const key of before) {
      if (!after.has(key)) {
        const entry = this.byKey.get(key)
        if (entry && entry.panes.delete(pane) && !entry.panes.size) {
          this.byKey.delete(key)
          entry.stop?.()
        }
      }
    }
    for (const key of after) {
      if (before.has(key)) {
        continue
      }
      addedSurface ||= isSurface(key)
      const entry = this.byKey.get(key)
      if (entry) {
        entry.panes.add(pane)
        continue
      }
      const next: { panes: Set<string>; stop?: () => void } = { panes: new Set([pane]) }
      this.byKey.set(key, next)
      if (isSurface(key)) {
        next.stop = this.subscribe?.(key, () => this.wake(key))
      }
    }
    return addedSurface
  }

  clear(): void {
    for (const { stop } of this.byKey.values()) {
      stop?.()
    }
    this.byKey.clear()
  }
}

function isSurface(key: Watch): key is WorkerSurface {
  return key.startsWith('chat:') || key.startsWith('pane:') || key.startsWith('pty:')
}
