import { describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../testing/app-store-test-fixture'
import { makeTab } from '../../terminals/testing/terminal-tab.test-fixture'
import { makeTabGroup, makeUnifiedTab } from './tab-group.test-fixture'
import { buildHydratedTabState } from './tabs-hydration'
import { resolveActivatedWorktreeSurface } from '../worktrees/session/active-worktree-surface'
import { dockableWorktreeFloatingTabId } from './tabs-floating-panel-actions'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }))

vi.stubGlobal('window', {
  api: { worktrees: { updateMeta: vi.fn() }, ui: { set: vi.fn() }, pty: { kill: vi.fn() } }
})

const WT = 'repo1::/tmp/feature'

function seedMainAndFloating(): ReturnType<typeof createTestStore> {
  const store = createTestStore()
  seedStore(store, {
    activeWorktreeId: WT,
    unifiedTabsByWorktree: {
      [WT]: [
        makeUnifiedTab({ id: 't1', worktreeId: WT, groupId: 'g-main' }),
        makeUnifiedTab({ id: 't2', worktreeId: WT, groupId: 'g-float' })
      ]
    },
    groupsByWorktree: {
      [WT]: [
        makeTabGroup({ id: 'g-main', worktreeId: WT, activeTabId: 't1', tabOrder: ['t1'] }),
        makeTabGroup({
          id: 'g-float',
          worktreeId: WT,
          activeTabId: 't2',
          tabOrder: ['t2'],
          floating: true
        })
      ]
    },
    layoutByWorktree: {
      [WT]: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'g-main' },
        second: { type: 'leaf', groupId: 'g-float' }
      }
    },
    activeGroupIdByWorktree: { [WT]: 'g-main' }
  })
  return store
}

describe('floating tab group activation', () => {
  it('toggle creates a floating terminal without moving the active group, then hides and shows', () => {
    const store = createTestStore()
    seedStore(store, {
      activeWorktreeId: WT,
      unifiedTabsByWorktree: {
        [WT]: [makeUnifiedTab({ id: 't1', worktreeId: WT, groupId: 'g-main' })]
      },
      groupsByWorktree: {
        [WT]: [makeTabGroup({ id: 'g-main', worktreeId: WT, activeTabId: 't1', tabOrder: ['t1'] })]
      },
      layoutByWorktree: { [WT]: { type: 'leaf', groupId: 'g-main' } },
      activeGroupIdByWorktree: { [WT]: 'g-main' }
    })

    store.getState().toggleWorktreeFloatingPanel(WT)

    let state = store.getState()
    const floatingGroup = state.groupsByWorktree[WT].find((group) => group.floating === true)
    expect(floatingGroup?.tabOrder).toHaveLength(1)
    expect(floatingGroup?.activeTabId).toBe(floatingGroup?.tabOrder[0])
    expect(
      state.unifiedTabsByWorktree[WT].find((tab) => tab.id === floatingGroup?.activeTabId)
        ?.contentType
    ).toBe('terminal')
    expect(state.activeGroupIdByWorktree[WT]).toBe('g-main')
    expect(state.worktreeFloatingPanelOpenByWorktree[WT]).toBe(true)

    store.getState().toggleWorktreeFloatingPanel(WT)
    state = store.getState()
    expect(state.worktreeFloatingPanelOpenByWorktree[WT]).toBe(false)
    expect(state.groupsByWorktree[WT].find((group) => group.floating === true)).toEqual(
      floatingGroup
    )

    store.getState().toggleWorktreeFloatingPanel(WT)
    state = store.getState()
    expect(state.worktreeFloatingPanelOpenByWorktree[WT]).toBe(true)
    expect(state.unifiedTabsByWorktree[WT]).toHaveLength(2)
  })

  it('activating a floating tab keeps the main group active and opens the panel', () => {
    const store = seedMainAndFloating()

    store.getState().activateTab('t2')

    const state = store.getState()
    expect(state.activeGroupIdByWorktree[WT]).toBe('g-main')
    expect(state.groupsByWorktree[WT].find((group) => group.id === 'g-float')?.activeTabId).toBe(
      't2'
    )
    expect(state.worktreeFloatingPanelOpenByWorktree[WT]).toBe(true)
  })

  it('closing the last main tab keeps an empty main group beside the floating one', () => {
    const store = seedMainAndFloating()

    store.getState().closeUnifiedTab('t1', { terminalRetirementHandled: true })

    const state = store.getState()
    expect(state.groupsByWorktree[WT].find((group) => group.id === 'g-main')).toMatchObject({
      tabOrder: []
    })
    expect(state.activeGroupIdByWorktree[WT]).toBe('g-main')
    expect(state.activeWorktreeId).toBe(WT)
  })

  it('dropping a tab never crosses the floating boundary or splits the floating group', () => {
    const store = seedMainAndFloating()
    const seeded = store.getState()
    seedStore(store, {
      unifiedTabsByWorktree: {
        [WT]: [
          ...seeded.unifiedTabsByWorktree[WT],
          makeUnifiedTab({ id: 't3', worktreeId: WT, groupId: 'g-float' })
        ]
      },
      groupsByWorktree: {
        [WT]: seeded.groupsByWorktree[WT].map((group) =>
          group.id === 'g-float' ? { ...group, tabOrder: ['t2', 't3'] } : group
        )
      }
    })
    const before = store.getState().groupsByWorktree[WT]

    const { dropUnifiedTab } = store.getState()
    expect(dropUnifiedTab('t1', { groupId: 'g-float' })).toBe(false)
    expect(dropUnifiedTab('t2', { groupId: 'g-main', index: 0 })).toBe(false)
    expect(dropUnifiedTab('t2', { groupId: 'g-main', splitDirection: 'right' })).toBe(false)
    // Tabs enter the panel only by a move, which never activates the floating group.
    expect(dropUnifiedTab('t1', { groupId: 'g-float' }, { acrossFloatingPanel: true })).toBe(false)
    expect(dropUnifiedTab('t3', { groupId: 'g-float', splitDirection: 'right' })).toBe(false)
    expect(store.getState().groupsByWorktree[WT]).toBe(before)
  })

  it('hydrating a worktree with only the floating group adds an active empty main group', () => {
    const session = {
      activeRepoId: null,
      activeWorktreeId: WT,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      unifiedTabs: { [WT]: [makeUnifiedTab({ id: 't2', worktreeId: WT, groupId: 'g-float' })] },
      tabGroups: {
        [WT]: [
          makeTabGroup({
            id: 'g-float',
            worktreeId: WT,
            activeTabId: 't2',
            tabOrder: ['t2'],
            floating: true
          })
        ]
      },
      tabGroupLayouts: { [WT]: { type: 'leaf', groupId: 'g-float' } },
      activeGroupIdByWorktree: { [WT]: 'g-float' }
    } satisfies WorkspaceSessionState

    const hydrated = buildHydratedTabState(session, new Set([WT]))

    const groups = hydrated.groupsByWorktree[WT]
    expect(groups).toHaveLength(2)
    const active = groups.find((group) => group.id === hydrated.activeGroupIdByWorktree[WT])
    expect(active?.floating).toBeUndefined()
    expect(active?.tabOrder).toEqual([])
    const layout = hydrated.layoutByWorktree[WT]
    expect(layout.type).toBe('split')
    expect(JSON.stringify(layout)).toContain(`"groupId":"${active?.id}"`)
    expect(JSON.stringify(layout)).toContain('"groupId":"g-float"')
  })
})

// The panel was opened while A was active, so its leaf sits beside A: split(split(A, F), B).
function seedFloatingBesideA(activeGroupId: string): ReturnType<typeof createTestStore> {
  const store = createTestStore()
  seedStore(store, {
    activeWorktreeId: WT,
    tabsByWorktree: {
      [WT]: [
        makeTab({ id: 't1', worktreeId: WT }),
        makeTab({ id: 't2', worktreeId: WT }),
        makeTab({ id: 't3', worktreeId: WT })
      ]
    },
    unifiedTabsByWorktree: {
      [WT]: [
        makeUnifiedTab({ id: 't1', worktreeId: WT, groupId: 'g-a' }),
        makeUnifiedTab({ id: 't2', worktreeId: WT, groupId: 'g-float' }),
        makeUnifiedTab({ id: 't3', worktreeId: WT, groupId: 'g-b' })
      ]
    },
    groupsByWorktree: {
      [WT]: [
        makeTabGroup({ id: 'g-a', worktreeId: WT, activeTabId: 't1', tabOrder: ['t1'] }),
        makeTabGroup({
          id: 'g-float',
          worktreeId: WT,
          activeTabId: 't2',
          tabOrder: ['t2'],
          floating: true
        }),
        makeTabGroup({ id: 'g-b', worktreeId: WT, activeTabId: 't3', tabOrder: ['t3'] })
      ]
    },
    layoutByWorktree: {
      [WT]: {
        type: 'split',
        direction: 'horizontal',
        first: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: 'g-a' },
          second: { type: 'leaf', groupId: 'g-float' }
        },
        second: { type: 'leaf', groupId: 'g-b' }
      }
    },
    activeGroupIdByWorktree: { [WT]: activeGroupId },
    worktreeFloatingPanelOpenByWorktree: { [WT]: true }
  })
  return store
}

describe('the floating group never takes the active group', () => {
  it("closing the panel's last tab keeps the active main group", () => {
    const store = seedFloatingBesideA('g-b')

    store.getState().closeUnifiedTab('t2', { terminalRetirementHandled: true })

    expect(store.getState().activeGroupIdByWorktree[WT]).toBe('g-b')
  })

  it('a drop that empties the main group beside the panel activates a main group', () => {
    const store = seedFloatingBesideA('g-a')

    expect(store.getState().dropUnifiedTab('t1', { groupId: 'g-b' })).toBe(true)

    expect(store.getState().activeGroupIdByWorktree[WT]).toBe('g-b')
  })

  it('a move that empties the main group beside the panel activates a main group', () => {
    const store = seedFloatingBesideA('g-a')

    store.getState().moveUnifiedTabToGroup('t1', 'g-b')

    expect(store.getState().activeGroupIdByWorktree[WT]).toBe('g-b')
  })

  it('a move never crosses the floating boundary', () => {
    const store = seedFloatingBesideA('g-a')
    const before = store.getState().groupsByWorktree[WT]

    store.getState().moveUnifiedTabToGroup('t3', 'g-float', { activate: true })
    store.getState().moveUnifiedTabToGroup('t2', 'g-b', { activate: true })

    expect(store.getState().groupsByWorktree[WT]).toBe(before)
    expect(store.getState().activeGroupIdByWorktree[WT]).toBe('g-a')
  })

  it('hiding the panel hands the global selection back to the main layout', () => {
    const store = seedFloatingBesideA('g-b')
    seedStore(store, {
      activeTabId: 't2',
      activeTabIdByWorktree: { [WT]: 't2' },
      activeTabType: 'terminal'
    })

    store.getState().toggleWorktreeFloatingPanel(WT)

    const state = store.getState()
    expect(state.worktreeFloatingPanelOpenByWorktree[WT]).toBe(false)
    expect(state.activeTabId).toBe('t3')
    expect(state.activeTabIdByWorktree[WT]).toBe('t3')
  })
})

describe("a hidden panel's tabs", () => {
  it('are not selected when the workspace is activated again', () => {
    const store = createTestStore()
    seedStore(store, {
      activeWorktreeId: 'other',
      tabsByWorktree: { [WT]: [makeTab({ id: 't2', worktreeId: WT })] },
      unifiedTabsByWorktree: {
        [WT]: [makeUnifiedTab({ id: 't2', worktreeId: WT, groupId: 'g-float' })]
      },
      groupsByWorktree: {
        [WT]: [
          makeTabGroup({ id: 'g-main', worktreeId: WT, activeTabId: null, tabOrder: [] }),
          makeTabGroup({
            id: 'g-float',
            worktreeId: WT,
            activeTabId: 't2',
            tabOrder: ['t2'],
            floating: true
          })
        ]
      },
      layoutByWorktree: {
        [WT]: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: 'g-main' },
          second: { type: 'leaf', groupId: 'g-float' }
        }
      },
      activeGroupIdByWorktree: { [WT]: 'g-main' },
      activeTabIdByWorktree: { [WT]: null },
      worktreeFloatingPanelOpenByWorktree: { [WT]: false }
    })

    const surface = resolveActivatedWorktreeSurface(store.getState(), WT, undefined, null)

    expect(surface.activeTabId).toBeNull()
  })
})

describe("moving the panel's tab to a split", () => {
  it('docks the visible tab right of the active main group and hides the emptied panel', () => {
    const store = seedFloatingBesideA('g-b')

    expect(store.getState().moveWorktreeFloatingTabToSplit(WT)).toBe(true)

    const state = store.getState()
    const dockedGroupId = state.unifiedTabsByWorktree[WT].find((tab) => tab.id === 't2')?.groupId
    const dockedGroup = state.groupsByWorktree[WT].find((group) => group.id === dockedGroupId)
    expect(dockedGroup).toMatchObject({ activeTabId: 't2', tabOrder: ['t2'] })
    expect(state.groupsByWorktree[WT].some((group) => group.floating === true)).toBe(false)
    expect(state.activeGroupIdByWorktree[WT]).toBe(dockedGroupId)
    expect(state.layoutByWorktree[WT]).toMatchObject({
      type: 'split',
      first: { type: 'leaf', groupId: 'g-a' },
      second: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'g-b' },
        second: { type: 'leaf', groupId: dockedGroupId }
      }
    })
    expect(state.worktreeFloatingPanelOpenByWorktree[WT]).toBe(false)
  })

  it('keeps a floating browser in the panel, whose page would reload in the main layer', () => {
    const store = seedFloatingBesideA('g-b')
    seedStore(store, {
      unifiedTabsByWorktree: {
        [WT]: store
          .getState()
          .unifiedTabsByWorktree[WT].map((tab) =>
            tab.id === 't2' ? { ...tab, contentType: 'browser' as const } : tab
          )
      }
    })

    expect(dockableWorktreeFloatingTabId(store.getState(), WT)).toBeNull()
    expect(store.getState().moveWorktreeFloatingTabToSplit(WT)).toBe(false)

    const docked = store.getState().unifiedTabsByWorktree[WT].find((tab) => tab.id === 't2')
    expect(docked?.groupId).toBe('g-float')
    expect(store.getState().worktreeFloatingPanelOpenByWorktree[WT]).toBe(true)
  })

  it('docks the only panel tab even when its leaf sits right of the active group', () => {
    const store = seedMainAndFloating()

    expect(store.getState().moveWorktreeFloatingTabToSplit(WT)).toBe(true)

    const state = store.getState()
    const dockedGroupId = state.unifiedTabsByWorktree[WT].find((tab) => tab.id === 't2')?.groupId
    expect(state.groupsByWorktree[WT].map((group) => group.id)).toEqual(['g-main', dockedGroupId])
    expect(state.layoutByWorktree[WT]).toMatchObject({
      type: 'split',
      first: { type: 'leaf', groupId: 'g-main' },
      second: { type: 'leaf', groupId: dockedGroupId }
    })
  })

  it('docks beside the first main group when the remembered active group is gone', () => {
    const store = seedMainAndFloating()
    seedStore(store, { activeGroupIdByWorktree: { [WT]: 'g-gone' } })

    expect(store.getState().moveWorktreeFloatingTabToSplit(WT)).toBe(true)

    const state = store.getState()
    const dockedGroupId = state.unifiedTabsByWorktree[WT].find((tab) => tab.id === 't2')?.groupId
    expect(state.groupsByWorktree[WT].map((group) => group.id)).toEqual(['g-main', dockedGroupId])
    expect(state.activeGroupIdByWorktree[WT]).toBe(dockedGroupId)
  })

  it('fills an empty active main group instead of splitting beside it', () => {
    const store = seedMainAndFloating()
    seedStore(store, {
      unifiedTabsByWorktree: {
        [WT]: [makeUnifiedTab({ id: 't2', worktreeId: WT, groupId: 'g-float' })]
      },
      groupsByWorktree: {
        [WT]: store
          .getState()
          .groupsByWorktree[WT].map((group) =>
            group.id === 'g-main' ? { ...group, activeTabId: null, tabOrder: [] } : group
          )
      }
    })

    expect(store.getState().moveWorktreeFloatingTabToSplit(WT)).toBe(true)

    const state = store.getState()
    expect(state.groupsByWorktree[WT]).toEqual([
      expect.objectContaining({ id: 'g-main', activeTabId: 't2', tabOrder: ['t2'] })
    ])
    expect(state.layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId: 'g-main' })
    expect(state.activeGroupIdByWorktree[WT]).toBe('g-main')
  })

  it("keeps the panel's other tabs in the hidden panel", () => {
    const store = seedFloatingBesideA('g-a')
    const seeded = store.getState()
    seedStore(store, {
      unifiedTabsByWorktree: {
        [WT]: [
          ...seeded.unifiedTabsByWorktree[WT],
          makeUnifiedTab({ id: 't4', worktreeId: WT, groupId: 'g-float' })
        ]
      },
      groupsByWorktree: {
        [WT]: seeded.groupsByWorktree[WT].map((group) =>
          group.id === 'g-float' ? { ...group, tabOrder: ['t2', 't4'] } : group
        )
      }
    })

    expect(store.getState().moveWorktreeFloatingTabToSplit(WT)).toBe(true)

    const state = store.getState()
    expect(state.groupsByWorktree[WT].find((group) => group.id === 'g-float')).toMatchObject({
      floating: true,
      activeTabId: 't4',
      tabOrder: ['t4']
    })
    expect(state.worktreeFloatingPanelOpenByWorktree[WT]).toBe(false)
  })
})

describe('moving a main tab to the floating panel', () => {
  it('creates the floating group, shows the tab there and keeps the active group', () => {
    const store = createTestStore()
    seedStore(store, {
      activeWorktreeId: WT,
      unifiedTabsByWorktree: {
        [WT]: [
          makeUnifiedTab({ id: 't1', worktreeId: WT, groupId: 'g-main' }),
          makeUnifiedTab({ id: 't3', worktreeId: WT, groupId: 'g-main' })
        ]
      },
      groupsByWorktree: {
        [WT]: [
          makeTabGroup({ id: 'g-main', worktreeId: WT, activeTabId: 't1', tabOrder: ['t1', 't3'] })
        ]
      },
      layoutByWorktree: { [WT]: { type: 'leaf', groupId: 'g-main' } },
      activeGroupIdByWorktree: { [WT]: 'g-main' }
    })

    expect(store.getState().moveTabToWorktreeFloatingPanel(WT, 't1')).toBe(true)

    const state = store.getState()
    expect(state.groupsByWorktree[WT].find((group) => group.floating === true)).toMatchObject({
      activeTabId: 't1',
      tabOrder: ['t1']
    })
    expect(state.groupsByWorktree[WT].find((group) => group.id === 'g-main')?.tabOrder).toEqual([
      't3'
    ])
    expect(state.activeGroupIdByWorktree[WT]).toBe('g-main')
    expect(state.worktreeFloatingPanelOpenByWorktree[WT]).toBe(true)
  })

  it("activates the remaining main group when the tab's own group empties", () => {
    const store = createTestStore()
    seedStore(store, {
      activeWorktreeId: WT,
      unifiedTabsByWorktree: {
        [WT]: [
          makeUnifiedTab({ id: 't1', worktreeId: WT, groupId: 'g-a' }),
          makeUnifiedTab({ id: 't3', worktreeId: WT, groupId: 'g-b' })
        ]
      },
      groupsByWorktree: {
        [WT]: [
          makeTabGroup({ id: 'g-a', worktreeId: WT, activeTabId: 't1', tabOrder: ['t1'] }),
          makeTabGroup({ id: 'g-b', worktreeId: WT, activeTabId: 't3', tabOrder: ['t3'] })
        ]
      },
      layoutByWorktree: {
        [WT]: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: 'g-a' },
          second: { type: 'leaf', groupId: 'g-b' }
        }
      },
      activeGroupIdByWorktree: { [WT]: 'g-b' }
    })

    expect(store.getState().moveTabToWorktreeFloatingPanel(WT, 't3')).toBe(true)

    const state = store.getState()
    expect(state.groupsByWorktree[WT].map((group) => group.id)).not.toContain('g-b')
    expect(state.activeGroupIdByWorktree[WT]).toBe('g-a')
  })

  it("keeps another active group when the moved tab's group empties", () => {
    const store = createTestStore()
    seedStore(store, {
      activeWorktreeId: WT,
      unifiedTabsByWorktree: {
        [WT]: [
          makeUnifiedTab({ id: 't0', worktreeId: WT, groupId: 'g-c' }),
          makeUnifiedTab({ id: 't1', worktreeId: WT, groupId: 'g-a' }),
          makeUnifiedTab({ id: 't3', worktreeId: WT, groupId: 'g-b' })
        ]
      },
      groupsByWorktree: {
        [WT]: [
          makeTabGroup({ id: 'g-c', worktreeId: WT, activeTabId: 't0', tabOrder: ['t0'] }),
          makeTabGroup({ id: 'g-a', worktreeId: WT, activeTabId: 't1', tabOrder: ['t1'] }),
          makeTabGroup({ id: 'g-b', worktreeId: WT, activeTabId: 't3', tabOrder: ['t3'] })
        ]
      },
      layoutByWorktree: {
        [WT]: {
          type: 'split',
          direction: 'horizontal',
          first: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'g-c' },
            second: { type: 'leaf', groupId: 'g-a' }
          },
          second: { type: 'leaf', groupId: 'g-b' }
        }
      },
      activeGroupIdByWorktree: { [WT]: 'g-a' }
    })

    expect(store.getState().moveTabToWorktreeFloatingPanel(WT, 't3')).toBe(true)

    expect(store.getState().activeGroupIdByWorktree[WT]).toBe('g-a')
  })

  it("keeps the active main group when the emptied group's sibling is a main group", () => {
    const store = createTestStore()
    seedStore(store, {
      activeWorktreeId: WT,
      unifiedTabsByWorktree: {
        [WT]: [
          makeUnifiedTab({ id: 't1', worktreeId: WT, groupId: 'g-a' }),
          makeUnifiedTab({ id: 't3', worktreeId: WT, groupId: 'g-b' }),
          makeUnifiedTab({ id: 't0', worktreeId: WT, groupId: 'g-c' }),
          makeUnifiedTab({ id: 't9', worktreeId: WT, groupId: 'g-float' })
        ]
      },
      groupsByWorktree: {
        [WT]: [
          makeTabGroup({ id: 'g-a', worktreeId: WT, activeTabId: 't1', tabOrder: ['t1'] }),
          makeTabGroup({ id: 'g-b', worktreeId: WT, activeTabId: 't3', tabOrder: ['t3'] }),
          makeTabGroup({ id: 'g-c', worktreeId: WT, activeTabId: 't0', tabOrder: ['t0'] }),
          makeTabGroup({
            id: 'g-float',
            worktreeId: WT,
            activeTabId: 't9',
            tabOrder: ['t9'],
            floating: true
          })
        ]
      },
      layoutByWorktree: {
        [WT]: {
          type: 'split',
          direction: 'horizontal',
          first: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'g-a' },
            second: { type: 'leaf', groupId: 'g-b' }
          },
          second: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'g-c' },
            second: { type: 'leaf', groupId: 'g-float' }
          }
        }
      },
      activeGroupIdByWorktree: { [WT]: 'g-c' }
    })

    expect(store.getState().moveTabToWorktreeFloatingPanel(WT, 't3')).toBe(true)

    expect(store.getState().activeGroupIdByWorktree[WT]).toBe('g-c')
  })

  it('creates nothing for a tab whose group is missing', () => {
    const store = seedMainAndFloating()
    seedStore(store, {
      unifiedTabsByWorktree: {
        [WT]: [
          ...store.getState().unifiedTabsByWorktree[WT],
          makeUnifiedTab({ id: 't9', worktreeId: WT, groupId: 'g-missing' })
        ]
      },
      groupsByWorktree: {
        [WT]: store.getState().groupsByWorktree[WT].filter((group) => group.floating !== true)
      }
    })
    const before = store.getState().groupsByWorktree[WT]

    expect(store.getState().moveTabToWorktreeFloatingPanel(WT, 't9')).toBe(false)

    expect(store.getState().groupsByWorktree[WT]).toBe(before)
  })

  it('keeps the last main group, emptied and active, beside the panel', () => {
    const store = seedMainAndFloating()

    expect(store.getState().moveTabToWorktreeFloatingPanel(WT, 't1')).toBe(true)

    const state = store.getState()
    expect(state.groupsByWorktree[WT]).toEqual([
      expect.objectContaining({ id: 'g-main', tabOrder: [] }),
      expect.objectContaining({ id: 'g-float', activeTabId: 't1', tabOrder: ['t2', 't1'] })
    ])
    expect(state.activeGroupIdByWorktree[WT]).toBe('g-main')
    expect(state.worktreeFloatingPanelOpenByWorktree[WT]).toBe(true)
  })
})
