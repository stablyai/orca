import { sampleMode } from './sample-mode.mjs'

const POLL_MS = 15_000
const SEEN_KEY = 'needsOmarSeen'
const TOGGLES = {
  escalation: 'notifyEscalations',
  spec: 'notifySpecs',
  blocked: 'notifyBlocked',
  goal: 'notifyGoals'
}
const SOURCES = { agent: 'agents', goal: 'goals' }

/** Splits new entries from the keys to remember; a source that failed to read forgets nothing. */
export function diffQueue(seen, items, failed) {
  const known = new Set(seen)
  const kept = seen.filter((key) => failed[SOURCES[key.split(':')[0]] ?? 'factory'])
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

/** Whether local time `now` falls in [start, end), which may wrap past midnight. */
export function inQuietHours(now, start, end) {
  const minutes = (value) => {
    const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value ?? '').trim())
    return match ? Number(match[1]) * 60 + Number(match[2]) : null
  }
  const from = minutes(start)
  const to = minutes(end)
  if (from === null || to === null || from === to) {
    return false
  }
  const at = now.getHours() * 60 + now.getMinutes()
  return from < to ? at >= from && at < to : at >= from || at < to
}

/** Entries the person wants announced now; escalations are critical and ignore quiet hours. */
async function wanted(orca, items) {
  const quiet = inQuietHours(
    new Date(),
    await orca.settings.get('quietHoursStart'),
    await orca.settings.get('quietHoursEnd')
  )
  const off = new Set()
  for (const [reason, key] of Object.entries(TOGGLES)) {
    if ((await orca.settings.get(key)) === false || (quiet && reason !== 'escalation')) {
      off.add(reason)
    }
  }
  return items.filter((item) => !off.has(item.reason))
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
    const { organisation, items, failed } = await readQueue(false)
    if (failed.factory && failed.agents) {
      return
    }
    // Per org, or one org's T-1 would silence another's.
    const key = organisation ? `${SEEN_KEY}:${organisation}` : SEEN_KEY
    const stored = await orca.storage.get(key)
    const previous = Array.isArray(stored) ? stored : []
    const { fresh, seen } = diffQueue(previous, items, failed)
    // The first run only records the backlog, so installing does not announce old work.
    const announce = Array.isArray(stored) && fresh.length > 0 ? await wanted(orca, fresh) : []
    if (announce.length > 0) {
      await orca.host.call('notifications.show', alertMessage(announce))
    }
    if (!Array.isArray(stored) || JSON.stringify(seen) !== JSON.stringify(previous)) {
      await orca.storage.set(key, seen)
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
