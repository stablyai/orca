import type { CodexRolloutHistoryReferences } from './codex-rollout-history-references-contract'

export type RolloutWaitKey = `rollout:${string}` | `attached:${string}` | `spawn:${string}`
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

export function createBackfillUnlinkGuard(
  references: CodexRolloutHistoryReferences,
  homes: readonly string[],
  imported: readonly string[],
  rolloutId: string,
  threadId: string | null,
  stillAllowed: () => Promise<boolean>
): {
  beforeUnlink: () => Promise<RolloutUnlinkBlock | null>
  verifyUnchanged: () => Promise<boolean>
} {
  // Only looked at: a change there leaves the rollout to the next sweep, which reads it.
  const importedUnchanged = async () => (await references.refresh?.(imported, true)) === true
  return {
    beforeUnlink: async () => {
      if ((await references.refresh?.(homes)) !== true || !(await importedUnchanged())) {
        return 'forkIndexIncomplete'
      }
      const waiting = await referencedByChild(references, rolloutId, threadId)
      if (waiting) {
        return waiting
      }
      // Refresh can wait for a folder to settle, so check the workspace and setting again.
      return (await stillAllowed()) ? null : 'stillAllowedFalse'
    },
    verifyUnchanged: async () =>
      (await references.refresh?.(homes, true)) === true && (await importedUnchanged())
  }
}
