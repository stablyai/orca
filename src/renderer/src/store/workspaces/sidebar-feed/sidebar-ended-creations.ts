import { onDesktopSidebarFeedInstalled } from './desktop-sidebar-feed'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

// Bounds an id main never lists, such as a create cancelled before main opened it.
const ENDED_LIMIT_MS = 10_000

let ended: ReadonlySet<string> = new Set()
let detachSettlement: (() => void) | null = null
const listeners = createListenerSet()

function publish(next: ReadonlySet<string>): void {
  ended = next
  listeners.notify()
}

function keep(listed: (creationId: string) => boolean): void {
  const next = new Set([...ended].filter(listed))
  if (next.size !== ended.size) {
    publish(next)
  }
}

/** The window ended its own creation; main's feed can list it a read longer, with nothing to draw. */
export function endWindowCreation(creationId: string): void {
  detachSettlement ??= onDesktopSidebarFeedInstalled(({ domains }) =>
    keep((id) => domains.creations.has(id))
  )
  publish(new Set(ended).add(creationId))
  setTimeout(() => keep((id) => id !== creationId), ENDED_LIMIT_MS)
}

export const subscribeEndedCreations = listeners.subscribe

export function readEndedCreations(): ReadonlySet<string> {
  return ended
}
