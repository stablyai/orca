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
      let watching = true
      const schedule = (delay: number): void => {
        if (pending) {
          refreshPending = true
          return
        }
        if (timer !== null) {
          return
        }
        timer = setTimeout(() => {
          timer = null
          void monitor()
        }, delay)
        timer.unref()
      }
      const monitor = async (): Promise<void> => {
        pending = true
        let delay: number | null = null
        try {
          const status = await client.status()
          backoff = 2_000
          if (status.jobs.length > 0) {
            delay = 2_000
          } else if (!watching) {
            delay = 60_000
          }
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
        } else if (delay !== null) {
          schedule(delay)
        }
      }
      const watcher = watch(heavyCommandPaths().directory, (event, filename) => {
        if (event === 'change' && (!filename || filename.toString() === 'queue.sqlite-wal')) {
          schedule(100)
        }
      })
      watcher.unref()
      watcher.on('error', (error) => {
        watching = false
        console.warn('[heavy-commands] Queue watcher:', error)
        schedule(backoff)
      })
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
