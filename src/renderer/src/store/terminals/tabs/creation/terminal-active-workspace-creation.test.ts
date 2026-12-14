import { describe, it, expect, vi } from 'vitest'
import type * as AgentStatusModule from '@/lib/agent-status/aggregation/worktree-agent-status'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../../../slices/worktrees/worktree.test-fixture'
import { drawTabsFromMain } from '../../../slices/tabs/tabs-drawn-from-main.test-fixture'

const mockUnregisterPtyDataHandlers = vi.hoisted(() => vi.fn<() => unknown[]>(() => []))
const mockRestorePtyDataHandlersAfterFailedShutdown = vi.hoisted(() => vi.fn())

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() }
}))

vi.mock('@/components/terminal-pane/pty-transport/delivery/pty-dispatcher', () => ({}))

vi.mock('@/components/terminal-pane/pty-transport/shutdown/pty-shutdown-data-suspension', () => ({
  restorePtyDataHandlersAfterFailedShutdown: mockRestorePtyDataHandlersAfterFailedShutdown,
  unregisterPtyDataHandlers: mockUnregisterPtyDataHandlers
}))

vi.mock('@/lib/agent-status/aggregation/worktree-agent-status', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentStatusModule>()
  return {
    ...actual,
    detectAgentStatusFromTitle: vi.fn().mockReturnValue(null)
  }
})

const mockApi = {
  worktrees: { updateMeta: vi.fn().mockResolvedValue({}) },
  pty: { kill: vi.fn().mockResolvedValue(undefined) },
  runtimeEnvironments: { call: vi.fn().mockResolvedValue({ ok: true, result: {} }) }
}
// @ts-expect-error -- minimal window.api stub for the store under test
globalThis.window = { api: mockApi }

describe('createTab beside a lone pane', () => {
  const wt = 'repo1::/path/wt1'

  function seededStore() {
    const store = createTestStore()
    seedStore(store, {
      worktreesByRepo: {
        repo1: [makeWorktree({ id: wt, repoId: 'repo1', path: '/path/wt1' })]
      },
      activeWorktreeId: wt
    })
    return store
  }

  function groupIdOf(
    store: ReturnType<typeof createTestStore>,
    terminalId: string
  ): string | undefined {
    return (store.getState().unifiedTabsByWorktree[wt] ?? []).find(
      (tab) => tab.entityId === terminalId || tab.id === terminalId
    )?.groupId
  }

  it('leaves the first terminal as the only pane', () => {
    const store = seededStore()
    const only = store.getState().createTab(wt)

    const s = store.getState()
    expect(s.groupsByWorktree[wt]).toHaveLength(1)
    expect(s.layoutByWorktree[wt]).toEqual({ type: 'leaf', groupId: groupIdOf(store, only.id) })
  })

  it('opens the second terminal in a new right-hand group and focuses it', () => {
    const store = seededStore()
    const first = store.getState().createTab(wt)
    const second = store.getState().createTab(wt)

    const s = store.getState()
    const firstGroupId = groupIdOf(store, first.id)
    const secondGroupId = groupIdOf(store, second.id)
    expect(firstGroupId).toBeDefined()
    expect(secondGroupId).toBeDefined()
    expect(secondGroupId).not.toBe(firstGroupId)
    expect(s.layoutByWorktree[wt]).toEqual({
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: firstGroupId },
      second: { type: 'leaf', groupId: secondGroupId }
    })
    expect(s.activeGroupIdByWorktree[wt]).toBe(secondGroupId)
    // Why: the runtime tab and its unified tab publish together — no empty right group survives.
    expect(s.groupsByWorktree[wt]?.find((g) => g.id === secondGroupId)?.tabOrder).toEqual([
      second.id
    ])
  })

  it('never opens a third pane: the third terminal opens opposite the focused pane', () => {
    const store = seededStore()
    const first = store.getState().createTab(wt)
    store.getState().createTab(wt)
    const third = store.getState().createTab(wt)

    const s = store.getState()
    // Why: both sides show a terminal, so it opens opposite the focused (second) pane.
    expect(groupIdOf(store, third.id)).toBe(groupIdOf(store, first.id))
    expect(s.groupsByWorktree[wt]).toHaveLength(2)
    expect(s.layoutByWorktree[wt]?.type).toBe('split')
  })

  it('opens beside without stealing focus when activate is false', () => {
    const store = seededStore()
    const first = store.getState().createTab(wt)
    const second = store.getState().createTab(wt, undefined, undefined, { activate: false })

    const s = store.getState()
    const firstGroupId = groupIdOf(store, first.id)
    expect(groupIdOf(store, second.id)).not.toBe(firstGroupId)
    expect(s.activeGroupIdByWorktree[wt]).toBe(firstGroupId)
    expect(s.layoutByWorktree[wt]?.type).toBe('split')
  })

  it('opens a terminal beside a lone editor pane', () => {
    const store = seededStore()
    const editor = store.getState().createUnifiedTab(wt, 'editor', { entityId: '/a.ts' })
    const terminal = store.getState().createTab(wt)

    expect(groupIdOf(store, terminal.id)).not.toBe(editor.groupId)
    expect(store.getState().layoutByWorktree[wt]?.type).toBe('split')
  })

  it('honours placementFixed so a reopen replays into its recorded group', () => {
    const store = seededStore()
    const first = store.getState().createTab(wt)
    const second = store.getState().createTab(wt, groupIdOf(store, first.id), undefined, {
      placementFixed: true
    })

    expect(groupIdOf(store, second.id)).toBe(groupIdOf(store, first.id))
    expect(store.getState().groupsByWorktree[wt]).toHaveLength(1)
  })

  it('leaves the floating terminal panel unsplit', () => {
    const store = seededStore()
    store.getState().createTab(FLOATING_TERMINAL_WORKTREE_ID)
    store.getState().createTab(FLOATING_TERMINAL_WORKTREE_ID)

    const s = store.getState()
    expect(s.groupsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]).toHaveLength(1)
    expect(s.layoutByWorktree[FLOATING_TERMINAL_WORKTREE_ID]?.type).toBe('leaf')
  })

  it('does not record pane-split discovery for an automatic terminal split', () => {
    const store = seededStore()
    const recordSpy = vi.spyOn(store.getState(), 'recordFeatureInteraction')
    store.getState().createTab(wt)
    store.getState().createTab(wt)

    expect(recordSpy.mock.calls.map(([id]) => id)).not.toContain('terminal-panes')
  })

  it('opens a file clicked in a lone terminal as a right split, with no DOM in sight', async () => {
    const store = seededStore()
    const terminal = store.getState().createTab(wt)
    // Why: upstream's main owns the layout and draws an opened editor tab with its frame.
    const drawn = await drawTabsFromMain(store)
    store.getState().openFile(
      {
        filePath: '/tmp/a.ts',
        relativePath: 'a.ts',
        worktreeId: wt,
        language: 'typescript',
        mode: 'edit'
      },
      { forceContentReload: true }
    )
    await drawn.settle()

    const s = store.getState()
    const editorTab = (s.unifiedTabsByWorktree[wt] ?? []).find(
      (tab) => tab.contentType === 'editor'
    )
    expect(editorTab?.groupId).toBeTruthy()
    expect(editorTab?.groupId).not.toBe(groupIdOf(store, terminal.id))
    expect(s.layoutByWorktree[wt]?.type).toBe('split')
    drawn.close()
  })
})
