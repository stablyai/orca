// @vitest-environment happy-dom
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { useAppStore } from '../../index'
import { hasSplitLandingGroup } from './split-landing-groups'
import { drawTabsFromMain, type TabsDrawnFromMain } from './tabs-drawn-from-main.test-fixture'
import { makeTabGroup, makeUnifiedTab } from './tab-group.test-fixture'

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

const WT = 'wt-close-empty-group'

// Invariant: only a person closing a chat keeps its emptied workspace selected.
describe('closing the last tab of the active workspace', () => {
  let main: TabsDrawnFromMain | undefined
  beforeEach(() => useAppStore.setState(useAppStore.getInitialState(), true))
  afterEach(() => {
    main?.close()
    main = undefined
    layoutApplyTestTransport.reset()
  })

  const cases = [
    { case: 'a person closes its chat', contentType: 'agent-session', by: 'user', stays: true },
    { case: 'the system closes its chat', contentType: 'agent-session', stays: false },
    { case: 'a person closes its terminal', contentType: 'terminal', by: 'user', stays: false }
  ] as const

  describe.each([{ drops: 'main' }, { drops: 'the window' }])('when $drops drops it', (path) => {
    it.each(cases)('$case', async ({ contentType, stays, ...close }) => {
      useAppStore.setState({
        activeWorktreeId: WT,
        activeWorkspaceExecutionHostId: 'local',
        getKnownWorktreeById: () => makeWorktree({ id: WT, repoId: 'repo-1', path: '/repo' }),
        unifiedTabsByWorktree: {
          [WT]: [
            makeUnifiedTab({
              id: 'last',
              entityId: 'entity',
              worktreeId: WT,
              groupId: 'G',
              executionHostId: 'local',
              contentType
            })
          ]
        },
        tabsByWorktree:
          contentType === 'terminal' ? { [WT]: [makeTab({ id: 'entity', worktreeId: WT })] } : {},
        groupsByWorktree: {
          [WT]: [makeTabGroup({ id: 'G', worktreeId: WT, tabOrder: ['last'], activeTabId: 'last' })]
        },
        layoutByWorktree: { [WT]: { type: 'leaf', groupId: 'G' } },
        activeGroupIdByWorktree: { [WT]: 'G' }
      })
      if (path.drops === 'main') {
        main = await drawTabsFromMain(useAppStore)
      } else {
        layoutApplyTestTransport.answerWith({ refuse: 'workspace_not_found' })
      }

      useAppStore
        .getState()
        .closeUnifiedTab('last', 'by' in close ? { recordClose: close.by } : undefined)
      await (main ? main.settle() : layoutApplyTestTransport.settle())

      await vi.waitFor(() =>
        expect(useAppStore.getState().unifiedTabsByWorktree[WT] ?? []).toEqual([])
      )
      expect(useAppStore.getState().activeWorktreeId).toBe(stays ? WT : null)
      expect(hasSplitLandingGroup(useAppStore.getState(), WT)).toBe(stays)
    })
  })
})
