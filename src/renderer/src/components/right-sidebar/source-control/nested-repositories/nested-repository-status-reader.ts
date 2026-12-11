import { runKeyedSerializedOperation } from '../../../../../../shared/concurrency/keyed-serialized-operations'
import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'
import type { NestedRepositoryStatusEntry } from '../../../../../../shared/git/status/nested-repository-status-types'

const statusSlots = new PrioritySemaphore(4)

type PendingRead = {
  path: string
  reuseLineStats: boolean
  resolve: (entry: NestedRepositoryStatusEntry) => void
  reject: (error: unknown) => void
}

export function createNestedRepositoryStatusReader(
  readRepositories: (
    paths: readonly string[],
    reuseLineStats: boolean
  ) => Promise<NestedRepositoryStatusEntry[]>,
  onEntry: (entry: NestedRepositoryStatusEntry) => void,
  onBusy: (busy: boolean) => void,
  onError: (error: string | null) => void
) {
  const queues = new Map<string, Promise<void>>()
  // Reads holding a slot together share one IPC; later arrivals flush on their own.
  const pending: PendingRead[] = []
  let flushScheduled = false
  let disposed = false

  const scheduleFlush = (): void => {
    if (flushScheduled || disposed) {
      return
    }
    flushScheduled = true
    queueMicrotask(() => {
      flushScheduled = false
      if (!disposed) {
        void flushPending()
      }
    })
  }

  async function flushPending(): Promise<void> {
    const batch = pending.splice(0)
    if (batch.length === 0) {
      return
    }
    // One IPC carries one line-stats mode; the rest wait for the next flush.
    const reuseLineStats = batch[0].reuseLineStats
    const group = batch.filter((read) => read.reuseLineStats === reuseLineStats)
    for (const read of batch) {
      if (read.reuseLineStats !== reuseLineStats) {
        pending.push(read)
      }
    }
    if (pending.length > 0) {
      scheduleFlush()
    }
    try {
      const entries = await readRepositories(
        group.map((read) => read.path),
        reuseLineStats
      )
      const byPath = new Map(entries.map((entry) => [entry.repositoryPath, entry]))
      for (const read of group) {
        const entry = byPath.get(read.path)
        if (entry) {
          read.resolve(entry)
        } else {
          read.reject(new Error(`No status returned for ${read.path}`))
        }
      }
    } catch (error) {
      for (const read of group) {
        read.reject(error)
      }
    }
  }

  function enqueueRead(
    path: string,
    reuseLineStats: boolean
  ): Promise<NestedRepositoryStatusEntry> {
    return new Promise((resolve, reject) => {
      pending.push({ path, reuseLineStats, resolve, reject })
      scheduleFlush()
    })
  }

  return {
    get busy(): boolean {
      return queues.size > 0
    },
    async read(paths: readonly string[], reuseLineStats = false): Promise<void> {
      if (disposed || paths.length === 0) {
        return
      }
      onBusy(true)
      onError(null)
      let failed = false
      await Promise.all(
        paths.map((path) => {
          // Serialize post-mutation reads behind the snapshot they supersede.
          const read = runKeyedSerializedOperation(queues, path, async () => {
            if (failed || queues.get(path) !== tail) {
              return
            }
            const release = await statusSlots.acquire(paths.length === 1 ? 0 : 1)
            try {
              if (failed || queues.get(path) !== tail) {
                return
              }
              const entry = await enqueueRead(path, reuseLineStats)
              if (queues.get(path) === tail) {
                onEntry(entry)
              }
            } catch (error) {
              // Git failures arrive as entries. An IPC rejection applies to the root.
              if (queues.get(path) === tail) {
                failed = true
                onError(error instanceof Error ? error.message : String(error))
              }
            } finally {
              release()
            }
          })
          const tail = queues.get(path)
          return read
        })
      )
      if (!disposed && queues.size === 0) {
        onBusy(false)
      }
    },
    dispose(): void {
      disposed = true
      queues.clear()
      const reads = pending.splice(0)
      for (const read of reads) {
        read.reject(new Error('The nested repository status reader was disposed.'))
      }
    }
  }
}
