import { sessionCrewChanges } from '../../../runtime/orchestration/crew/crew-changes'
import type { JournalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import type { StructuredAgentSessionHost } from './structured-agent-session-host'

let host: StructuredAgentSessionHost | null = null
let held = false
let stopWatchingHost: (() => void) | null = null
const heldListeners = new Set<(held: boolean) => void>()
const hostListeners = new Set<() => void>()

// Partial test hosts may omit reads.
function hostHoldsSessions(candidate: StructuredAgentSessionHost | null): boolean {
  return typeof candidate?.reads?.holdsSessions === 'function' && candidate.reads.holdsSessions()
}

// Failed notification must not trigger host reinstallation and duplicate ownership.
function publishHeld(): void {
  try {
    const next = hostHoldsSessions(host)
    if (next === held) {
      return
    }
    held = next
    for (const listener of heldListeners) {
      try {
        listener(next)
      } catch (error) {
        console.warn('[structured-agent-session] a held-chats listener threw', error)
      }
    }
  } catch (error) {
    console.warn('[structured-agent-session] reading whether chats are held failed', error)
  }
}

export function setStructuredAgentSessionHost(next: StructuredAgentSessionHost | null): void {
  stopWatchingHost?.()
  stopWatchingHost = null
  const changed = host !== next
  host = next
  if (changed) {
    sessionCrewChanges.notify()
  }
  try {
    stopWatchingHost =
      typeof next?.reads?.onSessionsHeld === 'function'
        ? next.reads.onSessionsHeld(publishHeld)
        : null
  } catch (error) {
    console.warn('[structured-agent-session] watching for held chats failed', error)
  }
  publishHeld()
  for (const listener of hostListeners) {
    try {
      listener()
    } catch (error) {
      console.warn('[structured-agent-session] a host listener threw', error)
    }
  }
}

/** Told after every install or removal, so a reader can follow the host it subscribes to. */
export function onStructuredAgentSessionHostChanged(listener: () => void): () => void {
  hostListeners.add(listener)
  return () => hostListeners.delete(listener)
}

/** Includes saved/live chats; constructing a host holds none. */
export function structuredAgentSessionsHeld(): boolean {
  return hostHoldsSessions(host)
}

export function onStructuredAgentSessionsHeldChanged(
  listener: (held: boolean) => void
): () => void {
  heldListeners.add(listener)
  return () => heldListeners.delete(listener)
}

export function getStructuredAgentSessionHost(): StructuredAgentSessionHost | null {
  return host
}

export function structuredAgentIdle(agent: string, recovered: boolean): boolean {
  return recovered && !host?.reads.hasRunningAgent(agent)
}

/** Uses `readJournal` on a real host, falling back to `journalReads` for minimal test doubles. */
export async function readStructuredJournal<T>(
  host: Pick<StructuredAgentSessionHost, 'journalReads'> &
    Partial<Pick<StructuredAgentSessionHost, 'readJournal'>>,
  sessionId: string,
  read: (reads: JournalSqlReads) => Promise<T>
): Promise<T> {
  return host.readJournal
    ? host.readJournal(sessionId, read)
    : read(await host.journalReads(sessionId))
}
