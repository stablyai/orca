import { sampleMode } from './sample-mode.mjs'

const POLL_MS = 15_000
const SEEN_KEY = 'needsOmarSeen'

/** Splits new entries from the keys to remember; a source that failed to read forgets nothing. */
export function diffQueue(seen, items, failed) {
  const known = new Set(seen)
  const kept = seen.filter((key) => failed[key.startsWith('agent:') ? 'agents' : 'factory'])
  return {
    fresh: items.filter((item) => !known.has(item.key)),
    seen: [...new Set([...items.map((item) => item.key), ...kept])]
  }
}

/** One notification however many entries arrived, within the host's length limits. */
export function alertMessage(items) {
  const [first] = items
  const single = items.length === 1
  const title = single ? first.title || 'Something needs you' : `${items.length} items need you`
  const body = single ? first.detail : items.map((item) => item.title).join('\n')
  return { title: title.slice(0, 120), body: body.slice(0, 1000) }
}

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./needs-omar.mjs').registerNeedsOmar>} readQueue
 */
export function createNeedsOmarAlerts(orca, readQueue) {
  return async function check() {
    // Sample rows are invented, so they never reach the desktop.
    if (!orca.host?.has('notifications.show') || (await sampleMode(orca))) {
      return
    }
    const { items, failed } = await readQueue(false)
    if (failed.factory && failed.agents) {
      return
    }
    const stored = await orca.storage.get(SEEN_KEY)
    const previous = Array.isArray(stored) ? stored : []
    const { fresh, seen } = diffQueue(previous, items, failed)
    // The first run only records the backlog, so installing does not announce old work.
    if (Array.isArray(stored) && fresh.length > 0) {
      await orca.host.call('notifications.show', alertMessage(fresh))
    }
    if (!Array.isArray(stored) || JSON.stringify(seen) !== JSON.stringify(previous)) {
      await orca.storage.set(SEEN_KEY, seen)
    }
  }
}

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {Parameters<typeof createNeedsOmarAlerts>[1]} readQueue
 */
export function watchNeedsOmar(orca, readQueue) {
  const check = createNeedsOmarAlerts(orca, readQueue)
  let busy = false
  const run = async () => {
    if (busy) {
      return
    }
    busy = true
    try {
      await check()
    } catch (error) {
      orca.log(`Needs-Omar alert not sent: ${error?.message}`)
    } finally {
      busy = false
    }
  }
  void run()
  setInterval(() => void run(), POLL_MS).unref?.()
}
