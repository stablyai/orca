import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  buildLayoutFrameStorePatch,
  type LayoutFrameStoreState
} from './workspace-layout-frame-store-patch'
import { buildLayoutFrameSlices, type LayoutFrameSlices } from './workspace-layout-frame-slices'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { DroppedTabRecordsState } from './frame-dropped-terminal-tab-records'
import {
  readRecordChanges,
  readTabMapChanges
} from '../../record-transitions/keyed-record-change-reads'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { LAYOUT_REMOTE_CLIENT_CAPABILITY } from '../../../../../shared/workspace-layout/published-layout/layout-intents-capability'
import { AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { structuredAgentSessionCreateParams } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import {
  clearRuntimeCompatibilityCache,
  markRuntimeEnvironmentCompatible
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { setFrameDrawnServerWorkspaces } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { useAppStore } from '@/store/index'
import { beginPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { ensureSimulatorTab } from '@/lib/simulator/tabs/ensure-simulator-tab'
import {
  DESKTOP_CREATED_SERVER_TAB_HOLDS,
  desktopCreatedServerTabEnvironments,
  forgetDesktopCreatedServerTab,
  forgetDesktopCreatedServerTabsOf,
  forgetPublishedServerTabs,
  isDesktopCreatedServerTab
} from './desktop-created-server-tabs'
import {
  holdFrameDrawnProvisionalChatTab,
  withFrameDrawnChatTabPlacement
} from './frame-drawn-chat-tab-placement'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const tab = (id: string, worktreeId: string): TerminalTab =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id and worktreeId are read by the patch's binding retirement.
  ({ id, worktreeId, ptyId: null, title: id }) as TerminalTab

function storeState(
  tabsByWorktree: Record<string, TerminalTab[]>
): LayoutFrameStoreState & DroppedTabRecordsState {
  return {
    tabsByWorktree,
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    layoutByWorktree: {},
    activeGroupIdByWorktree: {},
    activeTabIdByWorktree: {},
    activeFileIdByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeTabTypeByWorktree: {},
    browserTabsByWorktree: {},
    terminalLayoutsByTabId: {},
    ptyIdsByTabId: { closed: ['pty-closed'], kept: ['pty-kept'], moved: ['pty-moved'] },
    localOnlyScrollbackByTabId: { closed: { leaf: 'old output' } },
    openFiles: [],
    browserPagesByWorkspace: {},
    remoteBrowserPageHandlesByPageId: {}
  }
}

function frame(tabsByWorktree: Record<string, TerminalTab[]>): LayoutFrameSlices {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the patch reads only these slices of a frame with no editors, pages or groups.
  return {
    ...storeState(tabsByWorktree),
    editorDrafts: {},
    markdownFrontmatterVisible: {}
  } as unknown as LayoutFrameSlices
}

describe('buildLayoutFrameStorePatch', () => {
  it('retires the window binding of a tab main dropped, and only that tab', () => {
    const state = storeState({
      a: [tab('closed', 'a'), tab('kept', 'a')],
      b: [tab('moved', 'b')]
    })
    const patch = buildLayoutFrameStorePatch(state, frame({ a: [tab('kept', 'a')] }), ['a'])

    expect(patch.ptyIdsByTabId).toEqual({ kept: ['pty-kept'], moved: ['pty-moved'] })
    expect(patch.localOnlyScrollbackByTabId).toEqual({})
  })

  // Main holds no sole empty group, so a later frame for the workspace must not remove the landing.
  it('keeps a waiting landing when a frame lists no group for its workspace', () => {
    const landing: TabGroup = { id: 'G', worktreeId: 'a', activeTabId: null, tabOrder: [] }
    const state = {
      ...storeState({}),
      groupsByWorktree: { a: [landing] },
      layoutByWorktree: { a: { type: 'leaf' as const, groupId: 'G' } },
      activeGroupIdByWorktree: { a: 'G' },
      splitLandingGroupIds: { G: 'a' }
    }
    const patch = buildLayoutFrameStorePatch(state, frame({}), ['a'])

    expect({ ...state, ...patch }.groupsByWorktree.a).toEqual([landing])
  })

  // Order matters: a flush builds the destination ([to], new) before the source ([from], shown).
  it.each([
    [
      'a tab moved into a newly shown workspace',
      { from: [tab('moved', 'from'), tab('stays', 'from')], to: [tab('moved', 'to')] }
    ],
    ['a renamed workspace', { from: [tab('moved', 'from')], to: [tab('moved', 'to')] }]
  ])('keeps the live state of %s when its old workspace builds last', (_name, tabs) => {
    const layout = {
      root: { type: 'leaf' as const, leafId: 'leaf' },
      activeLeafId: 'leaf',
      expandedLeafId: null,
      ptyIdsByLeafId: { leaf: 'pty-moved' }
    }
    const page = { id: 'page-1', workspaceId: 'browser-moved', url: 'https://example.com' }
    const browserTab = { id: 'browser-moved', worktreeId: 'from' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: browser records with only the ids and fields the patch reads.
    const state = {
      ...storeState(tabs),
      terminalLayoutsByTabId: { moved: layout },
      browserTabsByWorktree: { from: [browserTab], to: [{ ...browserTab, worktreeId: 'to' }] },
      browserPagesByWorkspace: { 'browser-moved': [page] }
    } as unknown as LayoutFrameStoreState & DroppedTabRecordsState
    const fromNow = tabs.from.filter((row) => row.id !== 'moved')
    const patch = buildLayoutFrameStorePatch(
      state,
      frame(fromNow.length > 0 ? { from: fromNow } : {}),
      ['from']
    )
    const after = { ...state, ...patch }

    expect(after.terminalLayoutsByTabId.moved).toEqual(layout)
    expect(after.ptyIdsByTabId.moved).toEqual(['pty-moved'])
    expect(after.browserPagesByWorkspace['browser-moved']).toEqual([page])
  })

  // Readers update only what a write names; a full resync would rescan every workspace per frame.
  it('names only the framed workspace and its changed rows in every slice it writes', () => {
    const others = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`w${i}`, [tab(`t${i}`, `w${i}`)]])
    )
    const layout = (leafId: string) => ({
      root: { type: 'leaf' as const, leafId },
      activeLeafId: leafId,
      expandedLeafId: null
    })
    const state = {
      ...storeState({ ...others, a: [tab('a1', 'a'), tab('a2', 'a')] }),
      activeTabIdByWorktree: {
        ...Object.fromEntries(Object.keys(others).map((k) => [k, k])),
        a: 'a1'
      },
      terminalLayoutsByTabId: { a1: layout('l1'), a2: layout('l2'), t0: layout('l0') }
    }
    const renamed = { ...tab('a1', 'a'), title: 'renamed' }
    const built = {
      ...frame({ a: [renamed, tab('a2', 'a')] }),
      activeTabIdByWorktree: { a: 'a2' },
      terminalLayoutsByTabId: { a1: layout('l1'), a2: layout('l2b') }
    }
    const patch = buildLayoutFrameStorePatch(state, built, ['a'])

    expect(Object.keys(patch).sort()).toEqual(
      ['activeTabIdByWorktree', 'tabsByWorktree', 'terminalLayoutsByTabId'].sort()
    )
    const tabs = readTabMapChanges(patch.tabsByWorktree!, state.tabsByWorktree)
    expect(tabs?.kind === 'addressed' && [[...tabs.workspaceIds], [...tabs.tabIds]]).toEqual([
      ['a'],
      ['a1']
    ])
    const active = readRecordChanges(patch.activeTabIdByWorktree!, state.activeTabIdByWorktree)
    expect(active?.kind === 'addressed' && [...active.keys]).toEqual(['a'])
    const layouts = readRecordChanges(patch.terminalLayoutsByTabId!, state.terminalLayoutsByTabId)
    expect(layouts?.kind === 'addressed' && [...layouts.keys]).toEqual(['a2'])
  })
})

describe('buildLayoutFrameStorePatch: a pending open main already replaced', () => {
  const editorTab = (id: string, entityId: string): Tab => ({
    id,
    entityId,
    groupId: 'g',
    worktreeId: 'w',
    contentType: 'editor',
    label: entityId,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    isPreview: true
  })
  const file = (id: string, isDirty: boolean) => ({
    id,
    filePath: id,
    relativePath: id,
    worktreeId: 'w',
    language: 'plaintext',
    isDirty,
    isPreview: true,
    mode: 'edit' as const
  })
  const settles: ((outcome: string | null) => void)[] = []
  afterEach(() => {
    for (const settle of settles.splice(0)) {
      settle(null)
    }
  })

  // A paired server answers c's open after the frame where d's preview replaced c's tab.
  it.each([
    { case: 'drops a clean record', expected: ['/d'] },
    { case: 'keeps a dirty record', isDirty: true, expected: ['/c', '/d'] },
    // isDirty lags a debounced edit; the draft is the unsaved text.
    { case: 'keeps a record holding a draft', draft: 'x', expected: ['/c', '/d'] },
    {
      case: 'keeps a record another pending open still needs',
      otherOpen: true,
      expected: ['/c', '/d']
    }
  ])('$case whose drawn tab the frame removes', ({ isDirty, draft, otherOpen, expected }) => {
    settles.push(
      beginPendingTab('intent-c', 'w', '/c', { kind: 'open', wrapsTab: true }),
      beginPendingTab('tab-c', 'w', '/c', { kind: 'open', groupId: 'g' }),
      beginPendingTab('tab-d', 'w', '/d', { kind: 'open', groupId: 'g' })
    )
    if (otherOpen) {
      settles.push(beginPendingTab('tab-c2', 'w', '/c', { kind: 'open', groupId: 'g' }))
    }
    const state = {
      ...storeState({}),
      openFiles: [file('/c', isDirty === true), file('/d', false)],
      editorDrafts: Object.fromEntries(draft ? [['/c', draft]] : []),
      unifiedTabsByWorktree: { w: [editorTab('tab-c', '/c')] }
    }
    const built = {
      ...frame({}),
      unifiedTabsByWorktree: { w: [editorTab('tab-d', '/d')] }
    }
    const patch = buildLayoutFrameStorePatch(state, built, ['w'])
    expect((patch.openFiles ?? state.openFiles).map((entry) => entry.id)).toEqual(expected)
  })
})

describe('buildLayoutFrameSlices group fallback selection', () => {
  const layoutWithTwoSurvivingTabs = (worktreeId: string): PublishedWorkspaceLayout => ({
    worktreeId,
    groups: [
      { id: 'group-a', tabIds: ['tab-chat', 'tab-term-1'] },
      { id: 'group-b', tabIds: ['tab-term-2'] }
    ],
    groupLayout: {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: 'group-a' },
      second: { type: 'leaf', groupId: 'group-b' }
    },
    tabs: [
      {
        id: 'tab-chat',
        kind: 'agent-session',
        entityId: 'tab-chat',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: null,
        color: null,
        isPinned: false,
        isPreview: false
      },
      {
        id: 'tab-term-1',
        kind: 'terminal',
        entityId: 'tab-term-1',
        executionHostId: 'local',
        createdAt: 2,
        customTitle: null,
        color: null,
        isPinned: false,
        isPreview: false,
        terminal: {
          root: { type: 'leaf', leafId: '00000000-0000-4000-8000-000000000001' },
          panes: [{ leafId: '00000000-0000-4000-8000-000000000001' }]
        }
      },
      {
        id: 'tab-term-2',
        kind: 'terminal',
        entityId: 'tab-term-2',
        executionHostId: 'local',
        createdAt: 3,
        customTitle: null,
        color: null,
        isPinned: false,
        isPreview: false,
        terminal: {
          root: { type: 'leaf', leafId: '00000000-0000-4000-8000-000000000002' },
          panes: [{ leafId: '00000000-0000-4000-8000-000000000002' }]
        }
      }
    ],
    editorFiles: [],
    browserTabs: []
  })

  it('picks the most recently active surviving tab instead of tabOrder[0] when a group loses its active tab', () => {
    const wt = 'repo::/wt'
    const slices = buildLayoutFrameSlices({
      layouts: { [wt]: layoutWithTwoSurvivingTabs(wt) },
      facts: {
        tabLabels: { [wt]: { 'tab-chat': 'Chat' } },
        terminalRows: {},
        scrollback: {},
        browserTabs: {},
        browserPagesByWorkspace: {},
        localOnlyScrollbackByTabId: {}
      },
      view: {
        activeRepoId: null,
        activeWorktreeId: wt,
        activeTabId: 'tab-term-2',
        activeTabIdByWorktree: { [wt]: 'tab-term-2' },
        activeGroupIdByWorktree: { [wt]: 'group-b' },
        activeFileIdByWorktree: {},
        activeBrowserTabIdByWorktree: {},
        activeTabTypeByWorktree: { [wt]: 'terminal' },
        markdownFrontmatterVisible: {},
        groups: {
          [wt]: {
            'group-a': {
              activeTabId: 'tab-term-2',
              recentTabIds: ['tab-chat', 'tab-term-1', 'tab-term-2']
            },
            'group-b': {
              activeTabId: 'tab-term-2',
              recentTabIds: ['tab-term-2']
            }
          }
        },
        lastFocusedAt: {},
        panes: {},
        editorDrafts: {}
      }
    })
    const groupA = slices.groupsByWorktree[wt]?.find((group) => group.id === 'group-a')
    expect(groupA?.activeTabId).toBe('tab-term-1')
    expect(groupA?.recentTabIds).toEqual(['tab-chat', 'tab-term-1'])
  })

  it('falls back to tabOrder[0] when a group has no surviving recentTabIds', () => {
    const wt = 'repo::/wt'
    const slices = buildLayoutFrameSlices({
      layouts: { [wt]: layoutWithTwoSurvivingTabs(wt) },
      facts: {
        tabLabels: { [wt]: { 'tab-chat': 'Chat' } },
        terminalRows: {},
        scrollback: {},
        browserTabs: {},
        browserPagesByWorkspace: {},
        localOnlyScrollbackByTabId: {}
      },
      view: {
        activeRepoId: null,
        activeWorktreeId: wt,
        activeTabId: 'tab-term-2',
        activeTabIdByWorktree: { [wt]: 'tab-term-2' },
        activeGroupIdByWorktree: { [wt]: 'group-b' },
        activeFileIdByWorktree: {},
        activeBrowserTabIdByWorktree: {},
        activeTabTypeByWorktree: { [wt]: 'terminal' },
        markdownFrontmatterVisible: {},
        groups: {
          [wt]: {
            'group-a': { activeTabId: 'tab-term-2', recentTabIds: ['tab-term-2'] },
            'group-b': { activeTabId: 'tab-term-2', recentTabIds: ['tab-term-2'] }
          }
        },
        lastFocusedAt: {},
        panes: {},
        editorDrafts: {}
      }
    })
    const groupA = slices.groupsByWorktree[wt]?.find((group) => group.id === 'group-a')
    expect(groupA?.activeTabId).toBe('tab-chat')
  })
})

describe('buildLayoutFrameStorePatch focus after main closes the focused split', () => {
  const wt = 'repo::/wt'
  const leaf = (groupId: string) => ({ type: 'leaf' as const, groupId })
  const terminalTab = (id: string, createdAt: number) => {
    const leafId = `00000000-0000-4000-8000-00000000000${createdAt}`
    return {
      id,
      kind: 'terminal' as const,
      entityId: id,
      executionHostId: 'local' as const,
      createdAt,
      customTitle: null,
      color: null,
      isPinned: false,
      isPreview: false,
      terminal: { root: { type: 'leaf' as const, leafId }, panes: [{ leafId }] }
    }
  }

  // [A | N | B] as ((A | N) | B), focus in B; main closed B's last tab, so its frame drops B.
  it('focuses the group beside the closed one, as a window close does', () => {
    const aAndN = {
      type: 'split' as const,
      direction: 'horizontal' as const,
      first: leaf('group-a'),
      second: leaf('group-n')
    }
    const afterClose: PublishedWorkspaceLayout = {
      worktreeId: wt,
      groups: [
        { id: 'group-a', tabIds: ['tab-a'] },
        { id: 'group-n', tabIds: ['tab-n'] }
      ],
      groupLayout: aAndN,
      tabs: [terminalTab('tab-a', 1), terminalTab('tab-n', 2)],
      editorFiles: [],
      browserTabs: []
    }
    const slices = buildLayoutFrameSlices({
      layouts: { [wt]: afterClose },
      facts: {
        tabLabels: {},
        terminalRows: {},
        scrollback: {},
        browserTabs: {},
        browserPagesByWorkspace: {},
        localOnlyScrollbackByTabId: {}
      },
      view: {
        activeRepoId: null,
        activeWorktreeId: wt,
        activeTabId: null,
        activeTabIdByWorktree: {},
        activeGroupIdByWorktree: { [wt]: 'group-b' },
        activeFileIdByWorktree: {},
        activeBrowserTabIdByWorktree: {},
        activeTabTypeByWorktree: {},
        markdownFrontmatterVisible: {},
        groups: {},
        lastFocusedAt: {},
        panes: {},
        editorDrafts: {}
      }
    })
    const group = (id: string, tabId: string) => ({
      id,
      worktreeId: wt,
      activeTabId: tabId,
      tabOrder: [tabId]
    })
    const state = {
      ...storeState({}),
      groupsByWorktree: {
        [wt]: [group('group-a', 'tab-a'), group('group-b', 'tab-b'), group('group-n', 'tab-n')]
      },
      layoutByWorktree: {
        [wt]: {
          type: 'split' as const,
          direction: 'horizontal' as const,
          first: aAndN,
          second: leaf('group-b')
        }
      },
      activeGroupIdByWorktree: { [wt]: 'group-b' }
    }

    const patch = buildLayoutFrameStorePatch(state, slices, [wt])

    expect(patch.activeGroupIdByWorktree?.[wt]).toBe('group-n')
  })
})

describe('pre-first-frame provisional tabs on paired environments', () => {
  const ENV_ID = 'env-paired-1'
  const REPO_ID = 'repo-paired'
  const WT = `${REPO_ID}::/wt-new`
  const SETUP_TAB_ID = 'setup-term-1'
  const CHAT_SESSION_ID = 'chat-session-1'
  const CHAT_TAB_ID = `agent-session:${CHAT_SESSION_ID}`

  function runtimeStatusWith(capabilities: string[]) {
    const response = createCompatibleRuntimeStatusResponse(ENV_ID)
    return { ...response.result, capabilities }
  }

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

  function setupFrame(worktreeId: string, groupId = 'group-server'): LayoutFrameSlices {
    const setupTab = unifiedTab(worktreeId, SETUP_TAB_ID, groupId, 'terminal')
    const group: TabGroup = {
      id: groupId,
      worktreeId,
      activeTabId: SETUP_TAB_ID,
      tabOrder: [SETUP_TAB_ID]
    }
    return {
      ...frame({ [worktreeId]: [tab(SETUP_TAB_ID, worktreeId)] }),
      unifiedTabsByWorktree: { [worktreeId]: [setupTab] },
      groupsByWorktree: { [worktreeId]: [group] },
      layoutByWorktree: { [worktreeId]: { type: 'leaf', groupId } },
      activeGroupIdByWorktree: { [worktreeId]: groupId },
      activeTabIdByWorktree: { [worktreeId]: SETUP_TAB_ID },
      activeTabTypeByWorktree: { [worktreeId]: 'terminal' }
    }
  }

  function seedPairedWorktree(worktreeId: string): void {
    useAppStore.setState({
      worktreesByRepo: {
        [REPO_ID]: [
          makeWorktree({
            id: worktreeId,
            repoId: REPO_ID,
            hostId: `runtime:${ENV_ID}`,
            runtimeOwnerEnvironmentId: ENV_ID
          })
        ]
      },
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: `runtime:${ENV_ID}`
    })
  }

  beforeEach(() => {
    forgetDesktopCreatedServerTabsOf(WT)
    setFrameDrawnServerWorkspaces(ENV_ID, new Set())
    clearRuntimeCompatibilityCache()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  afterEach(() => {
    forgetDesktopCreatedServerTabsOf(WT)
    setFrameDrawnServerWorkspaces(ENV_ID, new Set())
    clearRuntimeCompatibilityCache()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  function assertPreFirstFrameChatHeldAcrossFrames(): void {
    holdFrameDrawnProvisionalChatTab(
      { kind: 'environment', environmentId: ENV_ID },
      WT,
      CHAT_TAB_ID
    )
    expect(desktopCreatedServerTabEnvironments(WT, CHAT_TAB_ID)).toEqual([ENV_ID])

    // withFrameDrawnChatTabPlacement still requires workspace-level frame-drawn gating.
    const createParams = structuredAgentSessionCreateParams({
      sessionId: CHAT_SESSION_ID,
      worktree: WT,
      agent: 'claude',
      randomUuid: () => '00000000-0000-4000-8000-000000000001'
    })
    expect(
      withFrameDrawnChatTabPlacement({
        target: { kind: 'environment', environmentId: ENV_ID },
        worktreeId: WT,
        sessionId: CHAT_SESSION_ID,
        params: createParams
      })
    ).toBe(createParams)

    const chatTab = unifiedTab(WT, CHAT_TAB_ID, 'group-local', 'agent-session', CHAT_SESSION_ID)
    const preFrameState: LayoutFrameStoreState & DroppedTabRecordsState = {
      ...storeState({}),
      unifiedTabsByWorktree: { [WT]: [chatTab] },
      groupsByWorktree: {
        [WT]: [
          { id: 'group-local', worktreeId: WT, activeTabId: CHAT_TAB_ID, tabOrder: [CHAT_TAB_ID] }
        ]
      },
      layoutByWorktree: { [WT]: { type: 'leaf', groupId: 'group-local' } },
      activeGroupIdByWorktree: { [WT]: 'group-local' },
      activeTabTypeByWorktree: { [WT]: 'agent-session' }
    }

    // Frame 1 arrives listing only [Setup]: Chat stays open, selected, and agent-session active.
    const frame1Patch = buildLayoutFrameStorePatch(
      preFrameState,
      setupFrame(WT),
      [WT],
      undefined,
      undefined,
      DESKTOP_CREATED_SERVER_TAB_HOLDS
    )
    const afterFrame1 = { ...preFrameState, ...frame1Patch }
    expect(afterFrame1.unifiedTabsByWorktree[WT]?.map((entry) => entry.id)).toEqual([
      SETUP_TAB_ID,
      CHAT_TAB_ID
    ])
    expect(afterFrame1.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(CHAT_TAB_ID)
    expect(afterFrame1.activeTabTypeByWorktree[WT]).toBe('agent-session')

    // Frame 2 publishes [Setup, Chat] with server pick = Chat: ledger clears and Chat stays active.
    const serverChatTab = unifiedTab(
      WT,
      CHAT_TAB_ID,
      'group-server',
      'agent-session',
      CHAT_SESSION_ID
    )
    const frame2: LayoutFrameSlices = {
      ...setupFrame(WT),
      unifiedTabsByWorktree: {
        [WT]: [unifiedTab(WT, SETUP_TAB_ID, 'group-server', 'terminal'), serverChatTab]
      },
      groupsByWorktree: {
        [WT]: [
          {
            id: 'group-server',
            worktreeId: WT,
            activeTabId: CHAT_TAB_ID,
            tabOrder: [SETUP_TAB_ID, CHAT_TAB_ID]
          }
        ]
      },
      activeTabTypeByWorktree: { [WT]: 'agent-session' }
    }
    forgetPublishedServerTabs([WT], (key) => frame2.unifiedTabsByWorktree[key])
    expect(isDesktopCreatedServerTab(afterFrame1.unifiedTabsByWorktree[WT], WT, CHAT_TAB_ID)).toBe(
      false
    )
    const frame2Patch = buildLayoutFrameStorePatch(
      afterFrame1,
      frame2,
      [WT],
      undefined,
      undefined,
      DESKTOP_CREATED_SERVER_TAB_HOLDS
    )
    const afterFrame2 = { ...afterFrame1, ...frame2Patch }
    expect(afterFrame2.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(CHAT_TAB_ID)
    expect(afterFrame2.activeTabTypeByWorktree[WT]).toBe('agent-session')
  }

  function assertPreFirstFrameSimulatorHeldAcrossFrame1(): void {
    seedPairedWorktree(WT)

    const simTabId = ensureSimulatorTab(WT)
    expect(simTabId).toBeTruthy()
    expect(desktopCreatedServerTabEnvironments(WT, simTabId!)).toEqual([ENV_ID])

    const state = useAppStore.getState()
    const preFrameState: LayoutFrameStoreState & DroppedTabRecordsState = {
      ...storeState({}),
      unifiedTabsByWorktree: state.unifiedTabsByWorktree,
      groupsByWorktree: state.groupsByWorktree,
      layoutByWorktree: state.layoutByWorktree,
      activeGroupIdByWorktree: state.activeGroupIdByWorktree,
      activeTabTypeByWorktree: state.activeTabTypeByWorktree
    }

    const frame1Patch = buildLayoutFrameStorePatch(
      preFrameState,
      setupFrame(WT),
      [WT],
      undefined,
      undefined,
      DESKTOP_CREATED_SERVER_TAB_HOLDS
    )
    const afterFrame1 = { ...preFrameState, ...frame1Patch }
    expect(afterFrame1.unifiedTabsByWorktree[WT]?.map((entry) => entry.id)).toEqual([
      SETUP_TAB_ID,
      simTabId
    ])
    expect(afterFrame1.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(simTabId)
    expect(afterFrame1.activeTabTypeByWorktree[WT]).toBe('simulator')
  }

  it('holds a pre-first-frame provisional chat across Frame 1 ([Setup]) and Frame 2 ([Setup, Chat]) when layout.remoteClient.v1 is true', () => {
    markRuntimeEnvironmentCompatible(
      ENV_ID,
      runtimeStatusWith([
        LAYOUT_REMOTE_CLIENT_CAPABILITY,
        AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY
      ])
    )
    assertPreFirstFrameChatHeldAcrossFrames()
  })

  it('holds a pre-first-frame provisional chat across Frame 1 ([Setup]) and Frame 2 ([Setup, Chat]) when host capability is unknown', () => {
    assertPreFirstFrameChatHeldAcrossFrames()
  })

  it('skips recording provisional chat and simulator tabs on a known legacy host without layout.remoteClient.v1', () => {
    markRuntimeEnvironmentCompatible(ENV_ID, runtimeStatusWith([]))
    seedPairedWorktree(WT)

    holdFrameDrawnProvisionalChatTab(
      { kind: 'environment', environmentId: ENV_ID },
      WT,
      CHAT_TAB_ID
    )
    expect(desktopCreatedServerTabEnvironments(WT, CHAT_TAB_ID)).toEqual([])

    const simTabId = ensureSimulatorTab(WT)
    expect(simTabId).toBeTruthy()
    expect(desktopCreatedServerTabEnvironments(WT, simTabId!)).toEqual([])
  })

  it('still records provisional chat and simulator tabs for an already frame-drawn workspace even when layout.remoteClient.v1 is cached false', () => {
    markRuntimeEnvironmentCompatible(ENV_ID, runtimeStatusWith([]))
    setFrameDrawnServerWorkspaces(ENV_ID, new Set([WT]))
    seedPairedWorktree(WT)

    holdFrameDrawnProvisionalChatTab(
      { kind: 'environment', environmentId: ENV_ID },
      WT,
      CHAT_TAB_ID
    )
    expect(desktopCreatedServerTabEnvironments(WT, CHAT_TAB_ID)).toEqual([ENV_ID])

    const simTabId = ensureSimulatorTab(WT)
    expect(simTabId).toBeTruthy()
    expect(desktopCreatedServerTabEnvironments(WT, simTabId!)).toEqual([ENV_ID])
  })

  it('records a pre-first-frame simulator tab and preserves simulator active tab type across Frame 1 when layout.remoteClient.v1 is true', () => {
    markRuntimeEnvironmentCompatible(ENV_ID, runtimeStatusWith([LAYOUT_REMOTE_CLIENT_CAPABILITY]))
    assertPreFirstFrameSimulatorHeldAcrossFrame1()
  })

  it('records a pre-first-frame simulator tab and preserves simulator active tab type across Frame 1 when host capability is unknown', () => {
    assertPreFirstFrameSimulatorHeldAcrossFrame1()
  })

  it('does not let an inactive held chat hijack activeTabTypeByWorktree from an active terminal', () => {
    holdFrameDrawnProvisionalChatTab(
      { kind: 'environment', environmentId: ENV_ID },
      WT,
      CHAT_TAB_ID
    )
    const setupTab = unifiedTab(WT, SETUP_TAB_ID, 'group-server', 'terminal')
    const chatTab = unifiedTab(WT, CHAT_TAB_ID, 'group-server', 'agent-session', CHAT_SESSION_ID)
    const state: LayoutFrameStoreState & DroppedTabRecordsState = {
      ...storeState({ [WT]: [tab(SETUP_TAB_ID, WT)] }),
      unifiedTabsByWorktree: { [WT]: [setupTab, chatTab] },
      groupsByWorktree: {
        [WT]: [
          {
            id: 'group-server',
            worktreeId: WT,
            activeTabId: SETUP_TAB_ID,
            tabOrder: [SETUP_TAB_ID, CHAT_TAB_ID]
          }
        ]
      },
      layoutByWorktree: { [WT]: { type: 'leaf', groupId: 'group-server' } },
      activeGroupIdByWorktree: { [WT]: 'group-server' },
      activeTabIdByWorktree: { [WT]: SETUP_TAB_ID },
      activeTabTypeByWorktree: { [WT]: 'terminal' }
    }

    const patch = buildLayoutFrameStorePatch(
      state,
      setupFrame(WT),
      [WT],
      undefined,
      undefined,
      DESKTOP_CREATED_SERVER_TAB_HOLDS
    )
    const after = { ...state, ...patch }
    expect(after.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(SETUP_TAB_ID)
    expect(after.activeTabTypeByWorktree[WT]).toBe('terminal')
  })

  it('clears draw-time records when a worktree is removed before Frame 1 arrives', () => {
    holdFrameDrawnProvisionalChatTab(
      { kind: 'environment', environmentId: ENV_ID },
      WT,
      CHAT_TAB_ID
    )
    expect(desktopCreatedServerTabEnvironments(WT, CHAT_TAB_ID)).toEqual([ENV_ID])

    forgetDesktopCreatedServerTabsOf(WT)
    expect(desktopCreatedServerTabEnvironments(WT, CHAT_TAB_ID)).toEqual([])
    expect(isDesktopCreatedServerTab(undefined, WT, CHAT_TAB_ID)).toBe(false)
  })

  it('does not resurrect a provisional chat closed before Frame 1 arrives', () => {
    holdFrameDrawnProvisionalChatTab(
      { kind: 'environment', environmentId: ENV_ID },
      WT,
      CHAT_TAB_ID
    )
    forgetDesktopCreatedServerTab(CHAT_TAB_ID)
    expect(desktopCreatedServerTabEnvironments(WT, CHAT_TAB_ID)).toEqual([])

    const preFrameState: LayoutFrameStoreState & DroppedTabRecordsState = {
      ...storeState({}),
      unifiedTabsByWorktree: { [WT]: [] },
      groupsByWorktree: {
        [WT]: [{ id: 'group-local', worktreeId: WT, activeTabId: null, tabOrder: [] }]
      },
      layoutByWorktree: { [WT]: { type: 'leaf', groupId: 'group-local' } },
      activeGroupIdByWorktree: { [WT]: 'group-local' },
      activeTabTypeByWorktree: { [WT]: 'terminal' }
    }

    const patch = buildLayoutFrameStorePatch(
      preFrameState,
      setupFrame(WT),
      [WT],
      undefined,
      undefined,
      DESKTOP_CREATED_SERVER_TAB_HOLDS
    )
    const after = { ...preFrameState, ...patch }
    expect(after.unifiedTabsByWorktree[WT]?.map((entry) => entry.id)).toEqual([SETUP_TAB_ID])
    expect(after.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(SETUP_TAB_ID)
    expect(after.activeTabTypeByWorktree[WT]).toBe('terminal')
  })
})
