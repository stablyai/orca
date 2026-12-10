import { heavyCommandPaths } from './heavy-command-paths'
import { HeavyCommandQueue } from './heavy-command-queue'
import { collectHeavyCommandPressure } from './heavy-command-pressure'

let host: Promise<HeavyCommandQueue> | null = null

export function prepareHeavyCommandHost(): Promise<HeavyCommandQueue> {
  if (host !== null) {
    return host
  }
  const opening = (async () => {
    const queue = await HeavyCommandQueue.open(heavyCommandPaths())
    await queue.pruneExited()
    await queue.samplePressure(collectHeavyCommandPressure)
    let pending = false
    const timer = setInterval(() => {
      if (pending) {
        return
      }
      pending = true
      void (async () => {
        if (queue.status().jobs.length === 0) {
          return
        }
        await queue.pruneExited()
        if (queue.status().queuedCount > 0) {
          await queue.samplePressure(collectHeavyCommandPressure)
        }
      })()
        .catch((error: unknown) => console.warn('[heavy-commands] Host monitor:', error))
        .finally(() => {
          pending = false
        })
    }, 2_000)
    timer.unref()
    return queue
  })()
  host = opening
  void opening.catch(() => {
    if (host === opening) {
      host = null
    }
  })
  return opening
}
