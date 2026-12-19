import { atom, Badge, plugin, read, set } from 'orca'
import type { Health } from './health-protocol'

const POLL_MS = 30_000
const health = atom<Health | null>(null)

async function load(): Promise<void> {
  try {
    set(health, await plugin.request('health', null))
  } catch {
    set(health, { project: null, components: [], error: 'The plugin worker did not answer' })
  }
}

export function watchRouter(): void {
  void load()
  setInterval(() => void load(), POLL_MS)
}

/** The router is whichever project heartbeat is named after it. */
export function RouterStatus() {
  const current = read(health)
  if (!current) {
    return null
  }
  const router = current.components.find(({ component }) => /router|dispatch/i.test(component))
  if (!router) {
    return <Badge>{current.error ? 'Router status unknown' : 'Router not monitored'}</Badge>
  }
  if (router.status === 'ok') {
    return <Badge tone="success">Router running</Badge>
  }
  const state = router.status === 'down' ? 'Router paused or stopped' : 'Router delayed'
  return <Badge tone="warning">{router.detail ? `${state}: ${router.detail}` : state}</Badge>
}
