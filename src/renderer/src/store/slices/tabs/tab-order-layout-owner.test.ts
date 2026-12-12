import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { isDrawnTabHeld } from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import { drawTabsFromMain, type TabsDrawnFromMain } from './tabs-drawn-from-main.test-fixture'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('../../testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})
vi.stubGlobal('window', { api: { worktrees: { updateMeta: vi.fn() }, ui: { set: vi.fn() } } })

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
})

const { useAppStore: store } = await import('@/store/index')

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

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('reorderUnifiedTabs main-first', () => {
  it('waits for main’s frame with no hold, draws on ok, and stays unchanged on refusal', async () => {
    await localWorkspaceWithTabs(['t1', 't2', 't3'])
    layoutApplyTestTransport.answerWith('pending')

    store.getState().reorderUnifiedTabs(GROUP, ['t3', 't2', 't1'], { recordInteraction: false })

    // Main-first: no local reorder and no drawn-tab hold before main's frame arrives.
    expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual(['t1', 't2', 't3'])
    for (const id of ['t1', 't2', 't3']) {
      expect(isDrawnTabHeld(WT, id)).toBe(false)
    }
    // One reorder, one command: main writes and draws it once.
    expect(layoutApplyTestTransport.sentOfType('moveTab')).toEqual([])
    expect(layoutApplyTestTransport.sentOfType('moveTabs')).toMatchObject([
      {
        type: 'moveTabs',
        toGroupId: GROUP,
        moves: [
          { tabId: 't3', index: 0, afterTabId: null },
          { tabId: 't2', index: 1, afterTabId: 't3' }
        ]
      }
    ])

    layoutApplyTestTransport.answerPending({ ok: false, code: 'tab_not_found' })
    await main!.settle()

    expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual(['t1', 't2', 't3'])

    store.getState().reorderUnifiedTabs(GROUP, ['t3', 't2', 't1'], { recordInteraction: false })
    expect(isDrawnTabHeld(WT, 't3')).toBe(false)
    layoutApplyTestTransport.answerWith('apply')
    layoutApplyTestTransport.answerPending()
    await main!.settle()

    expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual(['t3', 't2', 't1'])
  })

  it('still applies window-only membership changes (such as launch-slot removal) locally', async () => {
    await localWorkspaceWithTabs(['t1', 't2'])
    store.setState({
      groupsByWorktree: {
        [WT]: [
          {
            id: GROUP,
            worktreeId: WT,
            activeTabId: 't1',
            tabOrder: ['t1', 'agent-session-slot:1', 't2']
          }
        ]
      }
    })

    store.getState().reorderUnifiedTabs(GROUP, ['t1', 't2'], { recordInteraction: false })

    expect(layoutApplyTestTransport.sentOfType('moveTab')).toEqual([])
    expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual(['t1', 't2'])
  })

  it('falls back to local reorder when a paired server owns the workspace without a layout route', () => {
    store.setState(store.getInitialState(), true)
    store.setState({
      repos: [
        {
          ...repoBase,
          connectionId: 'env-1',
          executionHostId: 'runtime:env-1'
        }
      ],
      worktreesByRepo: {
        [REPO]: [
          makeWorktree({
            id: WT,
            repoId: REPO,
            path: '/work/feature',
            hostId: 'runtime:env-1',
            runtimeOwnerEnvironmentId: 'env-1'
          })
        ]
      },
      unifiedTabsByWorktree: {
        [WT]: [makeUnifiedTab('t1', 0), makeUnifiedTab('t2', 1)]
      },
      groupsByWorktree: {
        [WT]: [{ id: GROUP, worktreeId: WT, activeTabId: 't1', tabOrder: ['t1', 't2'] }]
      }
    })

    store.getState().reorderUnifiedTabs(GROUP, ['t2', 't1'], { recordInteraction: false })

    expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual(['t2', 't1'])
    expect(isDrawnTabHeld(WT, 't1')).toBe(false)
    expect(isDrawnTabHeld(WT, 't2')).toBe(false)
  })
})
