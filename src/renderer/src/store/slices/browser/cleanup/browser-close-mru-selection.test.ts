import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import type * as AgentStatusModule from '@/lib/agent-status/aggregation/worktree-agent-status'
// Why: load the real store first; the layout-apply mocks otherwise re-enter it mid-init (cycle).
import '@/store/index'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'

import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'

const mockUnregisterPtyDataHandlers = vi.hoisted(() => vi.fn<() => unknown[]>(() => []))
const mockRestorePtyDataHandlersAfterFailedShutdown = vi.hoisted(() => vi.fn())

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

const mockApi = {
  worktrees: { updateMeta: vi.fn().mockResolvedValue({}) },
  pty: { kill: vi.fn().mockResolvedValue(undefined) },
  runtimeEnvironments: { call: vi.fn().mockResolvedValue({ ok: true, result: {} }) }
}
// @ts-expect-error -- minimal window.api stub for the store under test
globalThis.window = { api: mockApi }

let main: TabsDrawnFromMain | undefined
afterEach(() => {
  main?.close()
  main = undefined
})

/** Every change is drawn once this resolves; at once with the switch off. */
async function settled(): Promise<void> {
  await main?.settle()
}

describe('setActiveWorktree', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockApi.worktrees.updateMeta.mockResolvedValue({})
  })

  it('reopens a closed browser tab into its recorded group, not a second pane', async () => {
    // Why: Cmd+Shift+T returns a tab to where it was; it is replay, not a new pane.
    const store = createTestStore()
    const wt = 'repo1::/path/wt1'

    seedStore(store, {
      worktreesByRepo: {
        repo1: [makeWorktree({ id: wt, repoId: 'repo1', path: '/path/wt1' })]
      },
      activeWorktreeId: wt
    })
    main = await drawTabsFromMain(store)

    store.getState().createBrowserTab(wt, 'https://first.example.com')
    await settled()
    const groupId = store.getState().activeGroupIdByWorktree[wt]
    const second = store.getState().createBrowserTab(wt, 'https://second.example.com', {
      targetGroupId: groupId,
      placementFixed: true
    })
    await settled()
    store.getState().closeBrowserTab(second.id)
    await settled()
    store.getState().reopenClosedBrowserTab(wt)
    await settled()

    const s = store.getState()
    expect(s.groupsByWorktree[wt]).toHaveLength(1)
    expect(s.layoutByWorktree[wt]?.type).toBe('leaf')
    expect(new Set((s.unifiedTabsByWorktree[wt] ?? []).map((tab) => tab.groupId)).size).toBe(1)
  })
})
