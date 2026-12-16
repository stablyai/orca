import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'

/** How an inventory may announce rows: `true` for a live update, or a hidden window's wake. */
export type MirrorCompletionNotification = boolean | { wakeHiddenSinceMs: number }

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
