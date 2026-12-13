import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../orca-runtime'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import type { RuntimeSyncedLeaf } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'

const TAB_ID = '11111111-1111-4111-8111-111111111111'
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const WORKTREE_ID = 'repo-1::/tmp/window-mirrored'

const leafWith = (paneRuntimeId: number): RuntimeSyncedLeaf => ({
  tabId: TAB_ID,
  worktreeId: WORKTREE_ID,
  leafId: LEAF_ID,
  paneRuntimeId,
  ptyId: null
})

function installedLeaf(runtime: OrcaRuntimeService): RuntimeLeafRecord | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's installed records; no public seam lists them by key.
  const internals = runtime as unknown as { leaves: ReadonlyMap<string, RuntimeLeafRecord> }
  return internals.leaves.get(`${TAB_ID}::${LEAF_ID}`)
}

// Only the main-owned path keeps records across syncs.
it.skipIf(!ORCA_LAYOUT_OWNER_IS_MAIN)(
  'a record replaced under its key in a sync is never kept for the leaf it replaced',
  async () => {
    const runtime = new OrcaRuntimeService()
    runtime.attachWindow(1)
    const first = leafWith(1)
    const second = leafWith(2)
    const tabs = [
      { tabId: TAB_ID, worktreeId: WORKTREE_ID, title: 'T', activeLeafId: LEAF_ID, layout: null }
    ]
    await runtime.syncWindowGraph(1, { tabs, leaves: [first] })
    // The same pane twice: `second` builds a record, then `first` keeps its own over it.
    await runtime.syncWindowGraph(1, { tabs, leaves: [second, first] })
    expect(installedLeaf(runtime)?.paneRuntimeId).toBe(1)
    // A sync of `second` alone must show `second`, not the record `first` kept.
    await runtime.syncWindowGraph(1, { tabs, leaves: [second] })
    expect(installedLeaf(runtime)?.paneRuntimeId).toBe(2)
  }
)
