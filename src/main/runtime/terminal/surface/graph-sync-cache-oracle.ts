// Test-only oracle check for the graph sync's kept pane records and scoped checks: each must equal a fresh build.

import { diffJsonValues, diffStringSets } from '#shared/workspace-layout/layout-cache-oracle-diff'
import { failMainLayoutCacheOracle } from '../../../persistence/terminal-topology/layout-cache-oracle-gate'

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

/** Incremental main-row status member updates must match an independent full recompute. */
export function verifyMainRowStatusMembersScope(diffs: readonly string[]): void {
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'main-row-status-members-scope',
      `diffs=${diffs.length}`,
      diffs.slice(0, 8)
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

/** Incremental composed leaves and bound-leaf index must equal a full composeMainTerminalSurfaces recompute. */
export function verifyIncrementalComposedGraph(args: {
  canonicalLeaves: readonly { tabId: string; leafId: string }[]
  composedByKey: ReadonlyMap<string, { ptyId: string | null }>
  boundComposedLeaves: ReadonlyMap<string, { ptyId: string | null }>
  freshLeaves: readonly { tabId: string; leafId: string; ptyId: string | null }[]
}): void {
  const { canonicalLeaves, composedByKey, boundComposedLeaves, freshLeaves } = args
  const diffs: string[] = []
  const expectedBoundKeys = new Set<string>()
  for (let i = 0; i < canonicalLeaves.length; i++) {
    const bound = canonicalLeaves[i]!
    const key = `${bound.tabId}::${bound.leafId}`
    const actual = composedByKey.get(key)
    const fresh = freshLeaves[i]
    if (fresh?.ptyId !== null && fresh !== undefined) {
      expectedBoundKeys.add(key)
    }
    if (diffs.length < 8) {
      diffs.push(...diffJsonValues(`composed[${JSON.stringify(key)}]`, actual, fresh))
    }
  }
  const boundKeyDiff = diffStringSets(
    'boundComposedLeaves',
    new Set(boundComposedLeaves.keys()),
    expectedBoundKeys
  )
  if (boundKeyDiff) {
    diffs.push(boundKeyDiff)
  }
  for (const [key, leaf] of boundComposedLeaves) {
    if (diffs.length >= 8) {
      break
    }
    if (composedByKey.get(key) !== leaf) {
      diffs.push(`boundComposedLeaves[${JSON.stringify(key)}] disagrees with composedByKey`)
    }
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'incremental-main-surface-composer',
      `leaves=${canonicalLeaves.length} bound=${boundComposedLeaves.size}`,
      diffs.slice(0, 8)
    )
  }
}

/** Incremental window-graph install must leave leavesByPtyId and every skipped bound leaf identical to a full walk. */
export function verifyIncrementalWindowGraphInstall(args: {
  leavesAfter: ReadonlyMap<string, { tabId: string; leafId: string; ptyId: string | null }>
  actualLeavesByPtyId: ReadonlyMap<
    string,
    readonly { tabId: string; leafId: string; ptyId: string | null }[]
  >
  skippedLeafDiffs: readonly string[]
  getLeafKey: (tabId: string, leafId: string) => string
}): void {
  const { leavesAfter, actualLeavesByPtyId, skippedLeafDiffs, getLeafKey } = args
  const diffs = skippedLeafDiffs.slice(0, 8)
  const expectedByPtyId = new Map<string, string[]>()
  for (const [key, leaf] of leavesAfter) {
    if (!leaf.ptyId) {
      continue
    }
    const bucket = expectedByPtyId.get(leaf.ptyId)
    if (bucket) {
      bucket.push(key)
    } else {
      expectedByPtyId.set(leaf.ptyId, [key])
    }
  }
  const ptyKeyDiff = diffStringSets(
    'leavesByPtyId.keys',
    new Set(actualLeavesByPtyId.keys()),
    new Set(expectedByPtyId.keys())
  )
  if (ptyKeyDiff) {
    diffs.push(ptyKeyDiff)
  }
  for (const [ptyId, expectedKeys] of expectedByPtyId) {
    if (diffs.length >= 8) {
      break
    }
    const actualBucket = actualLeavesByPtyId.get(ptyId) ?? []
    const actualKeys = actualBucket.map((leaf) => getLeafKey(leaf.tabId, leaf.leafId))
    if (
      actualKeys.length !== expectedKeys.length ||
      actualKeys.some(
        (key, index) => key !== expectedKeys[index] || actualBucket[index] !== leavesAfter.get(key)
      )
    ) {
      diffs.push(
        `leavesByPtyId[${JSON.stringify(ptyId)}]: actual=[${actualKeys.join(',')}] expected=[${expectedKeys.join(',')}]`
      )
    }
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'incremental-window-graph-install',
      `leaves=${leavesAfter.size} ptys=${actualLeavesByPtyId.size}`,
      diffs.slice(0, 8)
    )
  }
}
