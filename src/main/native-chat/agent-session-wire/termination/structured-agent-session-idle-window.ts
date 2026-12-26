import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionIdleSweepDeps } from './structured-agent-session-idle-sweep'

/** What the host passes in; the sweep supplies the rest. */
export type StructuredAgentSessionIdleSweepHostDeps = Pick<
  StructuredAgentSessionIdleSweepDeps,
  'intervalMs' | 'idleMs' | 'backgroundIdleMs' | 'onTick'
>

export type IdleWindowReads = {
  /** Read every tick so a settings change applies without a restart; null never stops a chat. */
  idleMs?: () => number | null
  /** The window for an unviewed chat with no tab (a bot's background run, a worker), read every
   *  tick; null leaves it to `idleMs`, the shorter of the two applies. */
  backgroundIdleMs?: (sessionId: string) => number | null
  /** A chat with no tab that nobody closed. */
  inBackground?: (sessionId: string) => boolean
  /** A client is subscribed to the chat; an early release leaves it to the window. */
  viewed?: (sessionId: string) => boolean
}

export function chatIdleWindow(
  reads: IdleWindowReads,
  sessionId: string,
  general: number | null
): number | null {
  const background =
    reads.inBackground?.(sessionId) && !reads.viewed?.(sessionId)
      ? (reads.backgroundIdleMs?.(sessionId) ?? null)
      : null
  return background === null ? general : Math.min(general ?? background, background)
}

/** Open with no tab here, nor in a teammate's own workspace, which the host's tab table never records. */
export function chatHasNoTab(
  { store, teammateListsChat }: Pick<StructuredAgentSessionHostDeps, 'store' | 'teammateListsChat'>,
  sessionId: string
): boolean {
  const workspaceId = store.getConversation(sessionId)?.location.workspaceId
  return (
    store.isSessionInBackground(sessionId) &&
    !(workspaceId && teammateListsChat?.(sessionId, workspaceId))
  )
}
