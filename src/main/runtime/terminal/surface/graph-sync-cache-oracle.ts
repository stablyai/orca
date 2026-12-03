// Test-only oracle check for the graph sync's kept pane records: each must equal a fresh build.

import { diffJsonValues } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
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
