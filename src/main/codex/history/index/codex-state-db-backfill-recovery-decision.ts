import type { CodexStateDbBackfillPendingRead } from './codex-state-db-off-main'

/** Recovery's first read: null means Codex's backfill still needs an app-server claimant. */
export function initialBackfillRecoveryOutcome({
  status,
  pending
}: CodexStateDbBackfillPendingRead): 'already-complete' | 'unreadable' | 'not-needed' | null {
  if (status.kind === 'complete') {
    return 'already-complete'
  }
  if (status.kind === 'unreadable') {
    return 'unreadable'
  }
  // Untracked or missing indexes are pending only once sessions/ holds enough rollouts.
  return pending === 'not-pending' ? 'not-needed' : null
}
