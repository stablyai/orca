import { expect, it } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const TAB_A = '11111111-1111-4111-8111-111111111111'
const TAB_B = '33333333-3333-4333-8333-333333333333'

// Main writes these rows only on the layout-owner path; the window writes them otherwise.
it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  "keeps a window's reported recent tabs through the held-row write, and a resend changes nothing",
  async () => {
    const { runtime } = setupLayoutOwnerRuntime()
    runtime.attachWindow(1)
    registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
      tabId: TAB_A,
      leafId: '22222222-2222-4222-8222-222222222222'
    })
    registerBoundPty(runtime, 'pty-b', WORKTREE_ID, null, {
      tabId: TAB_B,
      leafId: '44444444-4444-4444-8444-444444444444'
    })
    const graph = { tabs: [], leaves: [], mobileSessionTabs: [], rendererGeneration: 'gen-1' }
    await runtime.syncWindowGraph(1, graph)
    const listed = () => runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
    const group = (await listed()).tabGroups?.[0]
    expect(group?.tabOrder).toEqual([TAB_A, TAB_B])
    const view = {
      [WORKTREE_ID]: {
        activeGroupId: group!.id,
        activeTabByGroup: { [group!.id]: TAB_A },
        recentTabsByGroup: { [group!.id]: [TAB_B, TAB_A] }
      }
    }

    await runtime.syncWindowGraph(1, { ...graph, viewByWorkspace: view })
    const reported = await listed()
    expect(reported.tabGroups?.[0]).toMatchObject({
      activeTabId: TAB_A,
      recentTabIds: [TAB_B, TAB_A]
    })

    await runtime.syncWindowGraph(1, { ...graph, viewByWorkspace: view })
    const resent = await listed()
    expect(resent.snapshotVersion).toBe(reported.snapshotVersion)
    expect(resent.publicationEpoch).toBe('gen-1')
  }
)

it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'writes a windowless host under a headless epoch, which headless tab activation reads',
  async () => {
    const { runtime } = setupLayoutOwnerRuntime()
    registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
      tabId: TAB_A,
      leafId: '22222222-2222-4222-8222-222222222222'
    })
    await runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
    const listed = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
    expect(listed.tabs.map((row) => row.id)).toContain(
      `${TAB_A}::22222222-2222-4222-8222-222222222222`
    )
    expect(listed.publicationEpoch).toMatch(/^headless:/)
  }
)
