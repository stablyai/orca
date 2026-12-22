import type { StartedPluginWorker } from './plugin-worker-startup'

/** As long as one worker event may run, so only a request that outlives any event is cut off. */
export const PLUGIN_WORKER_DRAIN_MS = 5 * 60_000

type Drain = { pluginKey: string; end: () => void; stopped: Promise<void> }

/** Workers an update replaced: each finishes the work it already took, then stops. */
export class PluginWorkerDrains {
  private readonly drains = new Set<Drain>()

  start(pluginKey: string, worker: StartedPluginWorker): void {
    // One per plugin, so quick successive updates never pile up processes.
    void this.stop((key) => key === pluginKey)
    // The replacement must not wait for this worker's slot.
    worker.lease.release()
    let end = (): void => undefined
    const ended = new Promise<void>((resolve) => (end = resolve))
    const timer = setTimeout(end, PLUGIN_WORKER_DRAIN_MS)
    const stopped = Promise.race([worker.handle.whenIdle(), ended])
      .then(() => {
        clearTimeout(timer)
        return worker.handle.dispose()
      })
      .catch(() => undefined)
      .then(() => void this.drains.delete(drain))
    const drain: Drain = { pluginKey, end, stopped }
    this.drains.add(drain)
  }

  /** Stops the matching workers now, whatever they still have in flight. */
  async stop(matches: (pluginKey: string) => boolean): Promise<void> {
    const matching = [...this.drains].filter((drain) => matches(drain.pluginKey))
    for (const drain of matching) {
      drain.end()
    }
    await Promise.all(matching.map((drain) => drain.stopped))
  }
}
