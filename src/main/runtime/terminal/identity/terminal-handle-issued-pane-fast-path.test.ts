import { describe, expect, it, vi } from 'vitest'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { movePaneFirst, registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const TAB_A = '11111111-1111-4111-8111-111111111111'
const LEAF_A = '22222222-2222-4222-8222-222222222222'
const TAB_B = '33333333-3333-4333-8333-333333333333'
const LEAF_B = '44444444-4444-4444-8444-444444444444'
const TAB_C = '55555555-5555-4555-8555-555555555555'

function emptyGraph() {
  return { tabs: [], leaves: [], rendererGeneration: 'gen-1' }
}

describe('switch-on terminal handle issuedForPaneKey fast path', () => {
  it('preserves issuedForPaneKey across graph installs so sender refreshes stay on the terminal fast path', async () => {
    const { runtime } = setupLayoutOwnerRuntime()
    runtime.attachWindow(1)
    await runtime.syncWindowGraph(1, emptyGraph())

    registerBoundPty(runtime, 'pty-prealloc', WORKTREE_ID, null, {
      tabId: TAB_A,
      leafId: LEAF_A,
      incarnationId: 'inc-1'
    })
    registerBoundPty(runtime, 'pty-incarnation', WORKTREE_ID, null, {
      tabId: TAB_B,
      leafId: LEAF_B,
      incarnationId: 'inc-2'
    })

    const preAllocHandle = 'term_prealloc_fastpath'
    runtime.registerPreAllocatedHandleForPty('pty-prealloc', preAllocHandle)
    await runtime.syncWindowGraph(1, emptyGraph())

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads protected runtime state on ProvisioningRuntime instance.
    const internals = runtime as unknown as {
      handles: ReadonlyMap<string, { issuedForPaneKey?: string; ptyId: string | null }>
      terminalIdentity: { readonly revision: number }
      ptysById: ReadonlyMap<string, { ptyId: string }>
      issueHandle: (leaf: unknown) => string
      issuePtyHandle: (pty: unknown) => string
      agentProjections: {
        senders: {
          withPreparedPublication: <T>(fn: () => T) => Promise<T>
          buildForFramePass: () => (worktreeId: string) => unknown
          workForTest: () => { leafVisits: number; ptyVisits: number }
        }
      }
    }

    const leafB = runtime.leafRecord(TAB_B, LEAF_B)
    expect(leafB).toBeDefined()
    const incarnationHandle = internals.issueHandle(leafB)

    // Initial projection stamps issuedForPaneKey on both handles once.
    const ptyA = internals.ptysById.get('pty-prealloc')!
    const ptyB = internals.ptysById.get('pty-incarnation')!
    expect(internals.issuePtyHandle(ptyA)).toBe(preAllocHandle)
    expect(internals.issuePtyHandle(ptyB)).toBe(incarnationHandle)
    expect(internals.handles.get(preAllocHandle)?.issuedForPaneKey).toBe(makePaneKey(TAB_A, LEAF_A))
    expect(internals.handles.get(incarnationHandle)?.issuedForPaneKey).toBe(
      makePaneKey(TAB_B, LEAF_B)
    )

    // Subsequent graph syncs must not strip issuedForPaneKey from adopted or incarnation handles.
    await runtime.syncWindowGraph(1, emptyGraph())
    expect(internals.handles.get(preAllocHandle)?.issuedForPaneKey).toBe(makePaneKey(TAB_A, LEAF_A))
    expect(internals.handles.get(incarnationHandle)?.issuedForPaneKey).toBe(
      makePaneKey(TAB_B, LEAF_B)
    )

    // Warm the sender refresh gate after the graph sync.
    await internals.agentProjections.senders.withPreparedPublication(() =>
      internals.agentProjections.senders.buildForFramePass()(WORKTREE_ID)
    )
    const revBeforeFlush = internals.terminalIdentity.revision
    const workBeforeFlush = internals.agentProjections.senders.workForTest()

    // Simulated output/title flush calls issuePtyHandle before buildForFramePass: revision must stay flat and hit termFast.
    expect(internals.issuePtyHandle(ptyA)).toBe(preAllocHandle)
    expect(internals.issuePtyHandle(ptyB)).toBe(incarnationHandle)
    expect(internals.terminalIdentity.revision).toBe(revBeforeFlush)

    await internals.agentProjections.senders.withPreparedPublication(() =>
      internals.agentProjections.senders.buildForFramePass()(WORKTREE_ID)
    )
    const workAfterFlush = internals.agentProjections.senders.workForTest()
    expect(workAfterFlush.leafVisits).toBe(workBeforeFlush.leafVisits)
    expect(workAfterFlush.ptyVisits).toBe(workBeforeFlush.ptyVisits)

    // Moving a terminal to a new tab drops the stale pane stamp and updates it once.
    movePaneFirst(runtime, TAB_A, {
      worktreeId: WORKTREE_ID,
      tabId: TAB_C,
      leafId: LEAF_A,
      ptyId: 'pty-prealloc',
      incarnationId: 'inc-1'
    })
    await runtime.syncWindowGraph(1, emptyGraph())
    expect(internals.handles.get(preAllocHandle)?.issuedForPaneKey).toBeUndefined()
    expect(internals.issuePtyHandle(ptyA)).toBe(preAllocHandle)
    expect(internals.handles.get(preAllocHandle)?.issuedForPaneKey).toBe(makePaneKey(TAB_C, LEAF_A))

    // After the moved pane settles, steady-state graph sync + projection stays on the fast path.
    await runtime.syncWindowGraph(1, emptyGraph())
    expect(internals.handles.get(preAllocHandle)?.issuedForPaneKey).toBe(makePaneKey(TAB_C, LEAF_A))
    await internals.agentProjections.senders.withPreparedPublication(() =>
      internals.agentProjections.senders.buildForFramePass()(WORKTREE_ID)
    )
    const workAfterMove = internals.agentProjections.senders.workForTest()
    expect(internals.issuePtyHandle(ptyA)).toBe(preAllocHandle)
    await internals.agentProjections.senders.withPreparedPublication(() =>
      internals.agentProjections.senders.buildForFramePass()(WORKTREE_ID)
    )
    expect(internals.agentProjections.senders.workForTest().ptyVisits).toBe(workAfterMove.ptyVisits)
  })
})
