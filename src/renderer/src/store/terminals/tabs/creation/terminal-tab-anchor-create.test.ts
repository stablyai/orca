import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { CreateTerminalTabCommand } from '../../../../../../shared/rpc-contract/workspace-layout/workspace-layout-terminal-tab-params'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { makeWorktree } from '../../../slices/worktrees/worktree.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../../slices/tabs/tabs-drawn-from-main.test-fixture'
import { resetPaneStartOwnersForTests } from './pane-start-owner'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const { runtimeRpcClientWithLayoutApply } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const actual = await importOriginal<typeof RuntimeRpcCallModule>()
  const base = runtimeRpcClientWithLayoutApply({
    ...actual,
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
  async function callRuntimeRpc<TResult>(
    target: Parameters<typeof actual.callRuntimeRpc>[0],
    method: string,
    params?: unknown,
    options?: Parameters<typeof actual.callRuntimeRpc>[3]
  ): Promise<TResult> {
    if (
      target.kind === 'local' &&
      method === 'terminal.create' &&
      typeof params === 'object' &&
      params !== null &&
      'windowTabCreate' in params
    ) {
      // Parse with the real RPC Zod schema so stripped fields fail this test.
      const parsed = CreateTerminalTabCommand.parse(params.windowTabCreate)
      const reply = await layoutApplyTestTransport.call({ command: parsed })
      const response = reply.ok
        ? { terminal: { ptyId: 'pty-created' }, frameSeq: reply.frameSeq }
        : { refused: reply.code, frameSeq: reply.frameSeq }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal.create callers expect WindowTabCreateReply.
      return response as TResult
    }
    return base.callRuntimeRpc<TResult>(target, method, params, options)
  }
  return { ...base, callRuntimeRpc }
})

vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('../../../testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

vi.stubGlobal('window', {
  api: {
    worktrees: { updateMeta: vi.fn() },
    ui: { set: vi.fn(), focusWindow: vi.fn().mockResolvedValue(undefined) }
  }
})

const REPO = 'repo-1'
const WT = `${REPO}::/work/feature`
const GROUP = 'group-1'

const repoBase: Repo = {
  id: REPO,
  path: '/work/repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}

let main: TabsDrawnFromMain | undefined

afterEach(() => {
  main?.close()
  main = undefined
  resetPaneStartOwnersForTests()
})

const { useAppStore: store } = await import('@/store/index')
const { publishAgentLaunchTab } =
  await import('@/lib/agent-session/launch/pane/agent-launch-tab-publication')

function makeTerminalTab(id: string, sortOrder: number) {
  return {
    id,
    ptyId: null,
    worktreeId: WT,
    title: `Terminal ${sortOrder + 1}`,
    customTitle: null,
    color: null,
    sortOrder,
    createdAt: sortOrder + 1
  }
}

function makeUnifiedTab(id: string, sortOrder: number) {
  return {
    id,
    entityId: id,
    groupId: GROUP,
    worktreeId: WT,
    contentType: 'terminal' as const,
    label: `Terminal ${sortOrder + 1}`,
    customLabel: null,
    color: null,
    sortOrder,
    createdAt: sortOrder + 1
  }
}

async function localWorkspaceWithTabs(tabIds: readonly string[]) {
  store.setState(store.getInitialState(), true)
  store.setState({
    activeWorktreeId: WT,
    repos: [{ ...repoBase, executionHostId: 'local' }],
    worktreesByRepo: {
      [REPO]: [makeWorktree({ id: WT, repoId: REPO, path: '/work/feature', hostId: 'local' })]
    },
    tabsByWorktree: {
      [WT]: tabIds.map((id, index) => makeTerminalTab(id, index))
    },
    unifiedTabsByWorktree: {
      [WT]: tabIds.map((id, index) => makeUnifiedTab(id, index))
    },
    groupsByWorktree: {
      [WT]: [
        {
          id: GROUP,
          worktreeId: WT,
          activeTabId: tabIds[0] ?? null,
          tabOrder: [...tabIds]
        }
      ]
    },
    layoutByWorktree: {
      [WT]: { type: 'leaf', groupId: GROUP }
    },
    activeGroupIdByWorktree: { [WT]: GROUP },
    activeTabIdByWorktree: { [WT]: tabIds[0] ?? null }
  })
  main = await drawTabsFromMain(store)
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('anchored terminal tab creation', () => {
  it('draws a new tab next to its anchor on the first render and sends afterTabId without moveTab', async () => {
    await localWorkspaceWithTabs(['t1', 't2', 't3'])
    const observedOrders: string[][] = []
    const unsub = store.subscribe((next) => {
      const order = next.groupsByWorktree[WT]?.[0]?.tabOrder
      if (order) {
        observedOrders.push([...order])
      }
    })

    const created = store.getState().createTab(WT, GROUP, undefined, { afterTabId: 't1' })
    await layoutApplyTestTransport.settle()
    unsub()

    const expected = ['t1', created.id, 't2', 't3']
    const ordersWithCreated = observedOrders.filter((order) => order.includes(created.id))
    expect(ordersWithCreated.length).toBeGreaterThan(0)
    // First drawn position and every subsequent frame keep the tab next to t1, never at the end.
    for (const order of ordersWithCreated) {
      expect(order).toEqual(expected)
    }
    expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual(expected)

    const creates = layoutApplyTestTransport.sentOfType('createTerminalTab')
    expect(creates).toHaveLength(1)
    expect(creates[0]?.afterTabId).toBe('t1')
    expect(layoutApplyTestTransport.sentOfType('moveTab')).toEqual([])
  })

  it('places publishAgentLaunchTab next to its anchor on the first render without moveTab', async () => {
    await localWorkspaceWithTabs(['t1', 't2'])
    const observedOrders: string[][] = []
    const unsub = store.subscribe((next) => {
      const order = next.groupsByWorktree[WT]?.[0]?.tabOrder
      if (order) {
        observedOrders.push([...order])
      }
    })

    const published = publishAgentLaunchTab({
      requestId: 'req-1',
      worktreeId: WT,
      tabId: 'agent-tab-1',
      leafId: '33333333-3333-4333-8333-333333333333',
      launchAgent: 'claude',
      viewMode: 'terminal',
      viewer: 'none',
      placement: { afterTabId: 't1' }
    })
    await layoutApplyTestTransport.settle()
    unsub()

    const expected = ['t1', published.tabId, 't2']
    const ordersWithCreated = observedOrders.filter((order) => order.includes(published.tabId))
    expect(ordersWithCreated.length).toBeGreaterThan(0)
    for (const order of ordersWithCreated) {
      expect(order).toEqual(expected)
    }
    expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual(expected)
    expect(layoutApplyTestTransport.sentOfType('createTerminalTab')[0]?.afterTabId).toBe('t1')
    expect(layoutApplyTestTransport.sentOfType('moveTab')).toEqual([])
  })
})
