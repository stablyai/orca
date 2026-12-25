import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'

/** How an inventory may announce rows: `true` for a live update, or a hidden window's wake. A
 *  woken stream's live update (`live`) announces as any live update does. */
export type MirrorCompletionNotification = boolean | { wakeHiddenSinceMs: number; live?: true }

type EdgeFields = Pick<AgentStatusEntry, 'state' | 'stateStartedAt' | 'turnEndedAt'>

/**
 * Whether a woken mirror's row is news the hidden window hasn't seen. A row is news when its state,
 * segment start or turn end differs from the row this window holds; a mere re-stamp (updatedAt, a
 * title) is not. A pane this window never held is news only if its state began after the hide, so
 * a mirror first hydrated by a wake doesn't announce old rows.
 */
export function isWakeAttentionEdge(
  prior: EdgeFields | undefined,
  next: EdgeFields,
  wakeHiddenSinceMs: number
): boolean {
  if (!prior) {
    return next.stateStartedAt > wakeHiddenSinceMs
  }
  return (
    prior.state !== next.state ||
    prior.stateStartedAt !== next.stateStartedAt ||
    prior.turnEndedAt !== next.turnEndedAt
  )
}

/** A wake edge the host itself attests as a turn end or a need for input: a done carrying the
 *  host's turn-end stamp, or a waiting/blocked row. Such an edge is a turn this window can announce
 *  without having watched it start. */
export function isHostAttestedWakeEdge(next: EdgeFields): boolean {
  return next.state === 'done'
    ? next.turnEndedAt !== undefined
    : next.state === 'waiting' || next.state === 'blocked'
}
