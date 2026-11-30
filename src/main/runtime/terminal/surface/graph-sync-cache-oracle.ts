// Test-only oracle checks for the graph sync's kept records and indexes: each must equal a fresh build.

import { diffJsonValues } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { failMainLayoutCacheOracle } from './layout-cache-oracle-gate'

/** The title authority captured in one pass must be what each workspace's publisher answers. */
export function verifySessionTitleAuthority(
  captured: ReadonlyMap<string, ReadonlySet<string>>,
  fresh: ReadonlyMap<string, ReadonlySet<string>>
): void {
  const flat = (authority: ReadonlyMap<string, ReadonlySet<string>>) =>
    [...authority].map(([worktreeId, ids]) => [worktreeId, [...ids]])
  const diffs = diffJsonValues('sessionTitleAuthority', flat(captured), flat(fresh))
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('session-title-authority', 'capture', diffs)
  }
}

/** A compose index kept across republishes must equal one built from its list. */
export function verifyComposeIndexCache(label: string, cached: unknown, fresh: unknown): void {
  const diffs = diffJsonValues(label, cached, fresh)
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('compose-main-terminal-surfaces-index', label, diffs)
  }
}

/** A graph sync that kept a pane's record must hold what a rebuild would make. */
export function verifyLeafRecordReuse(kept: unknown, fresh: unknown, leafKey: string): void {
  const diffs = diffJsonValues(`leafRecord[${JSON.stringify(leafKey)}]`, kept, fresh)
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('graph-sync-leaf-record-reuse', leafKey, diffs)
  }
}

/** Row inputs matched in place must be the ones rowInputsOf builds. */
export function verifyRowInputsMatch(left: readonly unknown[], right: readonly unknown[]): void {
  if (left.length !== right.length || left.some((input, index) => input !== right[index])) {
    failMainLayoutCacheOracle('main-owned-row-inputs', 'rowInputsMatch', [
      `matched inputs differ from rowInputsOf (${left.length} vs ${right.length})`
    ])
  }
}
