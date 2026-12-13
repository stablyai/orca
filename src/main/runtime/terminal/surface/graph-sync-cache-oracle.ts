// Test-only oracle check for the graph sync's kept pane records and scoped checks: each must equal a fresh build.

import {
  diffJsonValues,
  diffStringSets
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { failMainLayoutCacheOracle } from './layout-cache-oracle-gate'

/** A graph sync that kept a pane's record must hold what a rebuild would make. */
export function verifyLeafRecordReuse(kept: unknown, fresh: unknown, leafKey: string): void {
  const diffs = diffJsonValues(`leafRecord[${JSON.stringify(leafKey)}]`, kept, fresh)
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('graph-sync-leaf-record-reuse', leafKey, diffs)
  }
}

/** A leaf's kept key must be the one its tab and leaf ids make. */
export function verifyLeafKeyCache(kept: string, fresh: string): void {
  if (kept !== fresh) {
    failMainLayoutCacheOracle('graph-sync-leaf-key', fresh, [`kept ${kept}, built ${fresh}`])
  }
}

/** Scoped title authority must touch the exact same worktrees as a full before/after capture. */
export function verifyScopedSessionTitleAuthority(
  actualTouched: ReadonlySet<string>,
  expectedTouched: ReadonlySet<string>
): void {
  const diff = diffStringSets('touchedWorktrees', actualTouched, expectedTouched)
  if (diff) {
    failMainLayoutCacheOracle(
      'scoped-session-title-authority',
      `actual=${actualTouched.size} expected=${expectedTouched.size}`,
      [diff]
    )
  }
}

/** Scoped main-row status member updates must not miss any changed workspace. */
export function verifyMainRowStatusMembersScope(missed: readonly string[]): void {
  if (missed.length > 0) {
    failMainLayoutCacheOracle(
      'main-row-status-members-scope',
      `missed=${missed.length}`,
      missed.slice(0, 8).map((id) => `missed worktree ${JSON.stringify(id)}`)
    )
  }
}

/** A tab's kept copy must equal the incoming tab field for field. */
export function verifySyncedTabReuse(kept: unknown, fresh: unknown, tabId: string): void {
  const diffs = diffJsonValues(`syncedTab[${JSON.stringify(tabId)}]`, kept, fresh)
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('synced-tab-reuse', tabId, diffs)
  }
}

/** Cached non-main snapshot keys must match scanning mobileSessionTabsByWorktree against owned workspaces. */
export function verifyNonMainSnapshotKeys(
  actual: ReadonlySet<string>,
  expected: ReadonlySet<string>
): void {
  const diff = diffStringSets('nonMainSnapshotKeys', actual, expected)
  if (diff) {
    failMainLayoutCacheOracle(
      'non-main-snapshot-keys',
      `actual=${actual.size} expected=${expected.size}`,
      [diff]
    )
  }
}
