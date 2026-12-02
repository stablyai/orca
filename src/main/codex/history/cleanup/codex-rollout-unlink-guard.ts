import type { CodexRolloutHistoryReferences } from './codex-rollout-history-references'

export type RolloutWaitKey = `rollout:${string}` | `attached:${string}`
type Referenced = { waitOn: RolloutWaitKey }
export type RolloutUnlinkBlock = Referenced | 'forkIndexIncomplete' | 'stillAllowedFalse'

export async function referencedByChild(
  references: CodexRolloutHistoryReferences,
  rolloutId: string,
  threadId: string | null
): Promise<Referenced | null> {
  if (threadId && (await references.hasAttachedChild(threadId))) {
    return { waitOn: `attached:${threadId}` }
  }
  return (await references.isReferenced(rolloutId)) ? { waitOn: `rollout:${rolloutId}` } : null
}

export async function checkBeforeBackfillUnlink(
  references: CodexRolloutHistoryReferences,
  homes: readonly string[],
  rolloutId: string,
  threadId: string | null,
  stillAllowed: () => Promise<boolean>
): Promise<RolloutUnlinkBlock | null> {
  if ((await references.refresh?.(homes)) !== true) {
    return 'forkIndexIncomplete'
  }
  const waiting = await referencedByChild(references, rolloutId, threadId)
  if (waiting) {
    return waiting
  }
  // Refresh can wait for a folder to settle, so check the workspace and setting again.
  return (await stillAllowed()) ? null : 'stillAllowedFalse'
}
