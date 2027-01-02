// Perf contract (PR #70587): holding a pre-first-frame provisional chat across a layout frame
// must do O(1) held-selection work and zero localStorage reads/writes per frame at N=10 and 10N=100
// gated paired workspaces.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  makeLayout,
  setupFrames
} from '@/runtime/workspace-layout/frames/local-pty-retirement.test-fixture'
import { LOCAL_LAYOUT_FRAMES } from '@/runtime/workspace-layout/frames/layout-frame-stream'
import { reorderTabInGroup } from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { layoutFrameSourceHolds } from '@/runtime/workspace-layout/frames/layout-frame-source-holds'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID as FLOATING } from '#shared/workspace/identity/floating-workspace-id'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import {
  DESKTOP_CREATED_SERVER_TAB_HOLDS,
  forgetDesktopCreatedServerTabsOf
} from './desktop-created-server-tabs'
import { serverTabCount } from './frame-drawn-desktop-created-tabs'
import { holdFrameDrawnProvisionalChatTab } from './frame-drawn-chat-tab-placement'
import type { LayoutFrameSlices } from './workspace-layout-frame-slices'
import { withHeldTabsAsDrawn } from './workspace-layout-frame-held-tabs'
import { heldTabSelectionsByWorktree } from './workspace-layout-frame-held-tab-selection'
import {
  buildLayoutFrameStorePatch,
  type LayoutFrameStoreState
} from './workspace-layout-frame-store-patch'
import type { DroppedTabRecordsState } from './frame-dropped-terminal-tab-records'

const pairedChatAsks = vi.hoisted(() => vi.fn())
vi.mock(import('@/runtime/web-session-tabs-sync/identity/mirror-row-ownership'), async (load) => {
  const real = await load()
  pairedChatAsks.mockImplementation(real.pairedFloatingChatIds)
  return { ...real, pairedFloatingChatIds: pairedChatAsks }
})

const ENV_ID = 'env-scale-1'
const HELD_WORKTREE = 'wt-0'
const CHAT_SESSION_ID = 'chat-scale-1'
const CHAT_TAB_ID = `agent-session:${CHAT_SESSION_ID}`

function makeCountingStorage() {
  const data = new Map<string, string>()
  const counts = { getItem: 0, setItem: 0 }
  const storage: Storage = {
    get length() {
      return data.size
    },
    clear() {
      data.clear()
    },
    getItem(key: string) {
      counts.getItem += 1
      return data.get(key) ?? null
    },
    key(index: number) {
      return [...data.keys()][index] ?? null
    },
    removeItem(key: string) {
      data.delete(key)
    },
    setItem(key: string, value: string) {
      counts.setItem += 1
      data.set(key, value)
    }
  }
  return { storage, counts }
}

const terminalRow = (id: string, worktreeId: string): TerminalTab =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: frame patching reads only id and worktreeId here.
  ({ id, worktreeId, ptyId: null, title: id }) as TerminalTab

function unifiedTab(
  worktreeId: string,
  id: string,
  groupId: string,
  contentType: Tab['contentType'],
  entityId = id
): Tab {
  return {
    id,
    entityId,
    groupId,
    worktreeId,
    contentType,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function buildScenario(workspaceCount: number) {
  const keys = Array.from({ length: workspaceCount }, (_, index) => `wt-${index}`)
  const stateTabs: Record<string, TerminalTab[]> = {}
  const stateUnified: Record<string, Tab[]> = {}
  const stateGroups: Record<string, TabGroup[]> = {}
  const stateLayout: LayoutFrameStoreState['layoutByWorktree'] = {}
  const stateActiveGroup: Record<string, string> = {}
  const stateActiveTab: Record<string, string> = {}
  const stateActiveType: LayoutFrameStoreState['activeTabTypeByWorktree'] = {}

  const frameTabs: Record<string, TerminalTab[]> = {}
  const frameUnified: Record<string, Tab[]> = {}
  const frameGroups: Record<string, TabGroup[]> = {}
  const frameLayout: LayoutFrameSlices['layoutByWorktree'] = {}
  const frameActiveGroup: Record<string, string> = {}
  const frameActiveTab: Record<string, string> = {}
  const frameActiveType: LayoutFrameSlices['activeTabTypeByWorktree'] = {}

  for (const key of keys) {
    const setupId = `setup-${key}`
    const serverGroupId = `group-server-${key}`
    frameTabs[key] = [terminalRow(setupId, key)]
    frameUnified[key] = [unifiedTab(key, setupId, serverGroupId, 'terminal')]
    frameGroups[key] = [
      { id: serverGroupId, worktreeId: key, activeTabId: setupId, tabOrder: [setupId] }
    ]
    frameLayout[key] = { type: 'leaf', groupId: serverGroupId }
    frameActiveGroup[key] = serverGroupId
    frameActiveTab[key] = setupId
    frameActiveType[key] = 'terminal'

    if (key === HELD_WORKTREE) {
      const localGroupId = 'group-local-wt-0'
      stateUnified[key] = [
        unifiedTab(key, CHAT_TAB_ID, localGroupId, 'agent-session', CHAT_SESSION_ID)
      ]
      stateGroups[key] = [
        { id: localGroupId, worktreeId: key, activeTabId: CHAT_TAB_ID, tabOrder: [CHAT_TAB_ID] }
      ]
      stateLayout[key] = { type: 'leaf', groupId: localGroupId }
      stateActiveGroup[key] = localGroupId
      stateActiveType[key] = 'agent-session'
    } else {
      stateTabs[key] = frameTabs[key]!
      stateUnified[key] = frameUnified[key]!
      stateGroups[key] = frameGroups[key]!
      stateLayout[key] = frameLayout[key]!
      stateActiveGroup[key] = serverGroupId
      stateActiveTab[key] = setupId
      stateActiveType[key] = 'terminal'
    }
  }

  const state: LayoutFrameStoreState & DroppedTabRecordsState = {
    tabsByWorktree: stateTabs,
    unifiedTabsByWorktree: stateUnified,
    groupsByWorktree: stateGroups,
    layoutByWorktree: stateLayout,
    activeGroupIdByWorktree: stateActiveGroup,
    activeTabIdByWorktree: stateActiveTab,
    activeFileIdByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeTabTypeByWorktree: stateActiveType,
    browserTabsByWorktree: {},
    terminalLayoutsByTabId: {},
    ptyIdsByTabId: {},
    localOnlyScrollbackByTabId: {},
    openFiles: [],
    browserPagesByWorkspace: {},
    browserAnnotationsByPageId: {},
    browserAnnotationMarkerIdsByPageId: {},
    remoteBrowserPageHandlesByPageId: {}
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only layout slices are read by held-tab selection and frame patch.
  const frameSlices = {
    tabsByWorktree: frameTabs,
    unifiedTabsByWorktree: frameUnified,
    groupsByWorktree: frameGroups,
    layoutByWorktree: frameLayout,
    activeGroupIdByWorktree: frameActiveGroup,
    activeTabIdByWorktree: frameActiveTab,
    activeFileIdByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeTabTypeByWorktree: frameActiveType,
    browserTabsByWorktree: {},
    terminalLayoutsByTabId: {},
    openFiles: [],
    browserPagesByWorkspace: {},
    remoteBrowserPageHandlesByPageId: {},
    editorDrafts: {},
    markdownFrontmatterVisible: {}
  } as unknown as LayoutFrameSlices

  return { keys, state, frameSlices }
}

describe('workspace-layout-frame held tabs scaling', () => {
  let counting = makeCountingStorage()

  beforeEach(() => {
    counting = makeCountingStorage()
    vi.stubGlobal('localStorage', counting.storage)
    clearRuntimeCompatibilityCache()
    forgetDesktopCreatedServerTabsOf(HELD_WORKTREE)
  })

  afterEach(() => {
    forgetDesktopCreatedServerTabsOf(HELD_WORKTREE)
    clearRuntimeCompatibilityCache()
    vi.unstubAllGlobals()
  })

  it.each([10, 100])(
    'keeps held-selection work and localStorage traffic constant across %i gated paired workspaces',
    (workspaceCount) => {
      holdFrameDrawnProvisionalChatTab(
        { kind: 'environment', environmentId: ENV_ID },
        HELD_WORKTREE,
        CHAT_TAB_ID
      )
      const { keys, state, frameSlices } = buildScenario(workspaceCount)

      // Reset storage counters after initial load/recording so only frame-apply traffic is measured.
      counting.counts.getItem = 0
      counting.counts.setItem = 0

      const patch = buildLayoutFrameStorePatch(
        state,
        frameSlices,
        keys,
        undefined,
        undefined,
        DESKTOP_CREATED_SERVER_TAB_HOLDS
      )

      // Correctness invariant: held chat stays active with agent-session type in wt-0.
      const after = { ...state, ...patch }
      expect(after.groupsByWorktree[HELD_WORKTREE]?.[0]?.activeTabId).toBe(CHAT_TAB_ID)
      expect(after.activeTabTypeByWorktree[HELD_WORKTREE]).toBe('agent-session')

      // Measure held-selection entry count directly and verify non-held workspaces exit early.
      const built = withHeldTabsAsDrawn(state, frameSlices, keys, DESKTOP_CREATED_SERVER_TAB_HOLDS)
      const instrumentedGroups = { ...built.groupsByWorktree }
      let nonHeldGroupReads = 0
      for (const key of keys) {
        if (key === HELD_WORKTREE) {
          continue
        }
        const value = instrumentedGroups[key]
        Object.defineProperty(instrumentedGroups, key, {
          get() {
            nonHeldGroupReads += 1
            return value
          },
          enumerable: true,
          configurable: true
        })
      }
      const selections = heldTabSelectionsByWorktree(
        state,
        frameSlices,
        { ...built, groupsByWorktree: instrumentedGroups },
        keys,
        DESKTOP_CREATED_SERVER_TAB_HOLDS
      )

      expect({
        setItem: counting.counts.setItem,
        getItem: counting.counts.getItem,
        heldSelectionWorkspaces: selections.size
      }).toEqual({
        setItem: 0,
        getItem: 0,
        heldSelectionWorkspaces: 1
      })
      expect(nonHeldGroupReads).toBe(0)
    }
  )
})

it.each([300, 3000])('skips recovery and ownership work for %i unrelated files', (count) => {
  const { state, frameSlices, keys } = buildScenario(1)
  let hostReads = 0
  let entityReads = 0
  state.openFiles = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    filePath: `/outside/${i}`,
    relativePath: String(i),
    worktreeId: 'outside',
    language: 'typescript',
    mode: 'edit',
    isDirty: false,
    get runtimeEnvironmentId() {
      hostReads++
      return 'remote'
    }
  }))
  state.unifiedTabsByWorktree.outside = state.openFiles.map((file) => ({
    ...unifiedTab('outside', `tab-${file.id}`, 'other', 'editor'),
    get entityId() {
      entityReads++
      return file.id
    }
  }))

  const patch = buildLayoutFrameStorePatch(state, frameSlices, keys)
  expect(patch.openFiles).toBeUndefined()
  expect({ hostReads, entityReads }).toEqual({ hostReads: 0, entityReads: 0 })
})

// PR #103587: looking for paired computers' chats read every floating tab once per tab.
it.each([100, 1000])('reads %i floating tabs once per list, and none for a project', (count) => {
  let reads = 0
  const tabs = Array.from({ length: count }, (_, i) => ({
    ...unifiedTab(FLOATING, `own-${i}`, 'g', 'terminal'),
    get contentType() {
      reads++
      return 'terminal' as const
    }
  }))
  useAppStore.setState({ unifiedTabsByWorktree: { [FLOATING]: tabs } })
  const ids = tabs.map((tab) => tab.id)
  const redraw = (key: string) =>
    layoutFrameSourceHolds(
      LOCAL_LAYOUT_FRAMES,
      useAppStore.getState(),
      new Map(),
      undefined,
      key === FLOATING
    )
  reads = 0
  redraw('project')
  expect(serverTabCount('project', ids)).toBe(count)
  expect(reads).toBe(0)
  expect(serverTabCount(FLOATING, ids)).toBe(count)
  redraw(FLOATING)
  expect(reads).toBe(count)
})

// PR #103587: every redrawn project was asked about, twice when rebuilt.
it.each([100, 1000])('looks for paired chats in none of %i rebuilt projects', async (count) => {
  const { emit, store } = setupFrames(FLOATING)
  const keys = Array.from({ length: count }, (_, i) => `repo::/work/${i}`)
  const perProject = Object.fromEntries(keys.map((key) => [key, []]))
  store.setState({ groupsByWorktree: perProject, unifiedTabsByWorktree: perProject })
  const workspaces = keys.map((key) => ({ key, layout: makeLayout(key, []) }))
  await emit({ type: 'snapshot', epoch: 'e', seq: 1, workspaces })
  pairedChatAsks.mockClear()
  await emit({
    type: 'records',
    epoch: 'e',
    seq: 2,
    workspaces: keys.map((key) => ({
      change: 'records',
      key,
      tabs: { set: [{ ...makeLayout(key, []).tabs[0]!, color: 'red' }] }
    }))
  })
  expect(store.getState().unifiedTabsByWorktree[keys[0]!]?.[0]?.color).toBe('red')
  expect(pairedChatAsks).toHaveBeenCalledTimes(0)
})

const pairedChat = (id: string, groupId = 'g'): Tab => ({
  ...unifiedTab(FLOATING, id, groupId, 'agent-session'),
  executionHostId: 'runtime:studio'
})

// PR #103587: a drop this window had already decided searched every tab for a move to send main.
it.each([100, 1000])('drops a paired chat among %i tabs in linear work', (count) => {
  const own = Array.from({ length: count - 2 }, (_, i) =>
    unifiedTab(FLOATING, `own-${i}`, 'g', 'terminal')
  )
  const ids = own.map((tab) => tab.id)
  const group = { id: 'g', worktreeId: FLOATING, activeTabId: 'p', tabOrder: [...ids, 'p', 'q'] }
  useAppStore.setState({
    unifiedTabsByWorktree: { [FLOATING]: [...own, pairedChat('p'), pairedChat('q')] },
    groupsByWorktree: { [FLOATING]: [group] }
  })
  const filter = vi.spyOn(Array.prototype, 'filter')
  const tabOrder = [...ids, 'q', 'p']
  reorderTabInGroup(FLOATING, { kind: 'reorder', tabId: 'q', groupId: 'g', tabOrder })
  const visits = filter.mock.contexts.reduce<number>(
    (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
    0
  )
  filter.mockRestore()
  expect(useAppStore.getState().groupsByWorktree[FLOATING]?.[0]?.tabOrder).toEqual(tabOrder)
  expect(visits).toBeLessThanOrEqual(10 * count)
})

// PR #103587: one kept chat scanned every open file, in the merge and again in the selection.
it.each([750, 7500])('keeps a paired chat without reading %i open files', (count) => {
  const { state, frameSlices } = buildScenario(1)
  let reads = 0
  state.openFiles = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    filePath: `/outside/${i}`,
    relativePath: String(i),
    get worktreeId() {
      reads++
      return 'outside'
    },
    language: 'typescript',
    mode: 'edit',
    isDirty: false
  }))
  state.unifiedTabsByWorktree[FLOATING] = [pairedChat('p')]
  state.groupsByWorktree[FLOATING] = [
    { id: 'g', worktreeId: FLOATING, activeTabId: 'p', tabOrder: ['p'] }
  ]
  useAppStore.setState({ unifiedTabsByWorktree: state.unifiedTabsByWorktree })
  const { held } = layoutFrameSourceHolds(
    LOCAL_LAYOUT_FRAMES,
    useAppStore.getState(),
    new Map(),
    undefined,
    true
  )
  const built = withHeldTabsAsDrawn(state, frameSlices, [FLOATING], held)
  const selections = heldTabSelectionsByWorktree(state, frameSlices, built, [FLOATING], held)
  expect(built.groupsByWorktree[FLOATING]?.[0]?.tabOrder).toEqual(['p'])
  expect(selections.size).toBe(1)
  expect(reads).toBe(0)
})
