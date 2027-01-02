import type { FreedForkParents } from './codex-rollout-fork-links'

export type CodexForkIndexIncompleteReason =
  | 'readError'
  | 'emptyPlainWithCompressedSibling'
  | 'archiveRestoredDuringScan'

/**
 * Fork/attached-child reference index for a single sweep.
 * Snapshots existing `archived_sessions/` filenames before walking `sessions/`, walks
 * `sessions/` to completion before resolving and walking `archived_sessions/`, ignores symlinks,
 * caches settled headers, and marks the scan incomplete whenever directory/header reads fail, an
 * empty/partial `.jsonl` sits beside a `.jsonl.zst` sibling, or archive state is unfinished or
 * restored mid-scan. Abandoned zero-byte archived files are ignored.
 */
export type CodexRolloutHistoryReferences = {
  /** Walks any root not yet scanned in this sweep. False if scan is incomplete. A fork in `imported`
   *  keeps its parent for the whole sweep, whatever is deleted. */
  scan(homes: readonly string[], imported?: readonly string[]): Promise<boolean>
  /** Backfill only. Rechecks folders where Codex may have published a fork since the scan. */
  refresh?(homes: readonly string[], verifyOnly?: boolean): Promise<boolean>
  /** Why `scan` returned false, so cleanup can record and log the exact keep reason. */
  getIncompleteReasons?(): Promise<readonly CodexForkIndexIncompleteReason[]>
  isReferenced(rolloutId: string): Promise<boolean>
  hasAttachedChild(threadId: string): Promise<boolean>
  forget(rolloutId: string, threadId?: string | null): Promise<FreedForkParents>
  save(): Promise<void>
}
