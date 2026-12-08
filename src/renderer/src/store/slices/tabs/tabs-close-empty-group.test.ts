import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../index'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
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

// Invariant: a group closes iff no live tab names it in groupId; its tabOrder may have drifted.
it.each([
  { case: 'lists only a sibling-owned tab', ownsTab: false, tabOrder: ['sibling', 'ghost'] },
  { case: 'owns a listed tab', ownsTab: true, tabOrder: ['sibling', 'own'] },
  { case: 'owns a tab its tabOrder lost', ownsTab: true, tabOrder: [] }
])('closeEmptyGroup when the group $case', ({ ownsTab, tabOrder }) => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [WT]: [
        makeUnifiedTab({ id: 'sibling', worktreeId: WT, groupId: 'right' }),
        ...(ownsTab ? [makeUnifiedTab({ id: 'own', worktreeId: WT, groupId: 'left' })] : [])
      ]
    },
    groupsByWorktree: {
      [WT]: [
        makeTabGroup({ id: 'left', worktreeId: WT, tabOrder }),
        makeTabGroup({ id: 'right', worktreeId: WT, tabOrder: ['sibling'], activeTabId: 'sibling' })
      ]
    },
    layoutByWorktree: {
      [WT]: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'left' },
        second: { type: 'leaf', groupId: 'right' }
      }
    },
    activeGroupIdByWorktree: { [WT]: 'left' }
  })

  expect(useAppStore.getState().closeEmptyGroup(WT, 'left')).toBe(!ownsTab)
  const state = useAppStore.getState()
  expect(state.groupsByWorktree[WT].map((group) => group.id)).toEqual(
    ownsTab ? ['left', 'right'] : ['right']
  )
  if (!ownsTab) {
    expect(state.layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId: 'right' })
    expect(state.unifiedTabsByWorktree[WT].map((tab) => tab.groupId)).toEqual(['right'])
  }
})

// Invariant: closing a group moves focus only when that group was the focused one.
const nestedLayout: TabGroupLayoutNode = {
  type: 'split',
  direction: 'horizontal',
  first: { type: 'leaf', groupId: 'B' },
  second: {
    type: 'split',
    direction: 'vertical',
    first: { type: 'leaf', groupId: 'A' },
    second: { type: 'leaf', groupId: 'C' }
  }
}

const GROUP_IDS = ['A', 'B', 'C']

function seedGroups(active: string, emptyGroup?: string): void {
  const tabFor = (groupId: string) => `tab-${groupId}`
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [WT]: GROUP_IDS.filter((id) => id !== emptyGroup).map((id) =>
        makeUnifiedTab({ id: tabFor(id), worktreeId: WT, groupId: id, contentType: 'terminal' })
      )
    },
    groupsByWorktree: {
      [WT]: GROUP_IDS.map((id) =>
        id === emptyGroup
          ? makeTabGroup({ id, worktreeId: WT })
          : makeTabGroup({
              id,
              worktreeId: WT,
              tabOrder: [tabFor(id)],
              activeTabId: tabFor(id)
            })
      )
    },
    layoutByWorktree: { [WT]: nestedLayout },
    activeGroupIdByWorktree: { [WT]: active }
  })
}

const focusCases = [
  { case: 'a non-active pane', active: 'C', closed: 'B', expected: 'C' },
  { case: 'the active pane', active: 'B', closed: 'B', expected: 'A' }
]

it.each(focusCases)(
  'closeEmptyGroup of $case keeps focus unless it was focused',
  ({ active, closed, expected }) => {
    seedGroups(active, closed)

    expect(useAppStore.getState().closeEmptyGroup(WT, closed)).toBe(true)
    expect(useAppStore.getState().activeGroupIdByWorktree[WT]).toBe(expected)
  }
)

it.each(focusCases)(
  'closing the last tab of $case keeps focus unless it was focused',
  ({ active, closed, expected }) => {
    seedGroups(active)

    useAppStore.getState().closeUnifiedTab(`tab-${closed}`)
    expect(useAppStore.getState().groupsByWorktree[WT].map((group) => group.id)).not.toContain(
      closed
    )
    expect(useAppStore.getState().activeGroupIdByWorktree[WT]).toBe(expected)
  }
)

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'closing the last editor tab through main-owned frames',
  () => {
    let main: TabsDrawnFromMain | undefined
    afterEach(() => {
      main?.close()
      main = undefined
    })

    it.each(focusCases)(
      'closing the last editor tab of $case keeps focus unless it was focused',
      async ({ active, closed, expected }) => {
        useAppStore.setState(useAppStore.getInitialState(), true)
        const tabFor = (groupId: string) => `tab-${groupId}`
        const fileFor = (groupId: string) => `/repo/${groupId}.ts`
        useAppStore.setState({
          unifiedTabsByWorktree: {
            [WT]: GROUP_IDS.map((id) =>
              makeUnifiedTab({
                id: tabFor(id),
                entityId: fileFor(id),
                worktreeId: WT,
                groupId: id,
                contentType: 'editor'
              })
            )
          },
          openFiles: GROUP_IDS.map((id) => ({
            id: fileFor(id),
            filePath: fileFor(id),
            relativePath: `${id}.ts`,
            worktreeId: WT,
            language: 'typescript',
            mode: 'edit' as const,
            isDirty: false
          })),
          groupsByWorktree: {
            [WT]: GROUP_IDS.map((id) =>
              makeTabGroup({
                id,
                worktreeId: WT,
                tabOrder: [tabFor(id)],
                activeTabId: tabFor(id)
              })
            )
          },
          layoutByWorktree: { [WT]: nestedLayout },
          activeGroupIdByWorktree: { [WT]: active }
        })
        main = await drawTabsFromMain(useAppStore)

        useAppStore.getState().closeUnifiedTab(tabFor(closed))
        await main.settle()

        expect(useAppStore.getState().groupsByWorktree[WT].map((group) => group.id)).not.toContain(
          closed
        )
        expect(useAppStore.getState().activeGroupIdByWorktree[WT]).toBe(expected)
      }
    )
  }
)
