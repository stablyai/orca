import { watch } from 'node:fs'
import { heavyCommandPaths } from './heavy-command-paths'
import { HeavyCommandWorkerClient } from './heavy-command-worker-client'

let host: Promise<HeavyCommandWorkerClient> | null = null

export function prepareHeavyCommandHost(): Promise<HeavyCommandWorkerClient> {
  if (host !== null) {
    return host
  }
  const opening = (async () => {
    const client = new HeavyCommandWorkerClient(true)
    try {
      await client.status()
      let pending = false
      let refreshPending = false
      let timer: NodeJS.Timeout | null = null
      let backoff = 2_000
      let due = 0
      const schedule = (delay: number): void => {
        if (pending) {
          refreshPending = true
          return
        }
        const next = performance.now() + delay
        if (timer !== null) {
          if (next >= due) {
            return
          }
          clearTimeout(timer)
        }
        due = next
        timer = setTimeout(() => {
          timer = null
          void monitor()
        }, delay)
        timer.unref()
      }
      const monitor = async (): Promise<void> => {
        pending = true
        let delay: number
        try {
          const status = await client.monitor()
          backoff = 2_000
          // A WAL notification can be lost or coalesced even while the watcher is healthy.
          delay =
            status.queuedCount > 0 && status.waitReason === 'unavailable'
              ? 1_000
              : status.jobs.length > 0
                ? 2_000
                : 5_000
        } catch (error) {
          console.warn('[heavy-commands] Host monitor:', error)
          backoff = Math.min(backoff * 2, 60_000)
          delay = backoff
        } finally {
          pending = false
        }
        if (refreshPending) {
          refreshPending = false
          schedule(100)
        } else {
          schedule(delay)
        }
      }
      try {
        const watcher = watch(heavyCommandPaths().directory, (_event, filename) => {
          if (!filename || filename.toString() === 'queue.sqlite-wal') {
            schedule(100)
          }
        })
        watcher.unref()
        watcher.on('error', (error) => console.warn('[heavy-commands] Queue watcher:', error))
      } catch (error) {
        console.warn('[heavy-commands] Queue watcher:', error)
      }
      schedule(0)
      return client
    } catch (error) {
      await client.close()
      throw error
    }
  })()
  host = opening
  void opening.catch(() => {
    if (host === opening) {
      host = null
    }
  })
  return opening
}
