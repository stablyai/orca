import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '#shared/workspace-layout/layout-cache-oracle-diff'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import {
  buildLayoutFrameStorePatch,
  type LayoutFrameStoreState
} from './workspace-layout-frame-store-patch'
import type { LayoutFrameSlices } from './workspace-layout-frame-slices'
import type { DroppedTabRecordsState } from './frame-dropped-terminal-tab-records'
import {
  readRecordChanges,
  readTabMapChanges
} from '../../record-transitions/keyed-record-change-reads'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import { LAYOUT_REMOTE_CLIENT_CAPABILITY } from '#shared/workspace-layout/published-layout/layout-intents-capability'
import { AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY } from '#shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { structuredAgentSessionCreateParams } from '#shared/agent-session/lifecycle/operations/structured-agent-session-create'
import {
  clearRuntimeCompatibilityCache,
  markRuntimeEnvironmentCompatible
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { setFrameDrawnServerWorkspaces } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { useAppStore } from '@/store/index'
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
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  drawnChatLabelChanges,
  type DrawnChatLabel
} from '@/runtime/local-structured-session-tabs-sync/frame-drawn-chat-tabs'
import {
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionVersionByWorktree
} from '@/runtime/local-structured-session-tabs-sync/inventory-generation-fence'
import { applyLocalStructuredSessionTabSnapshots } from '@/runtime/local-structured-session-tabs-sync/snapshot-apply'
import { patchTabLabels } from '../../slices/tabs/tab-group-state'
import { patchUnifiedTabsWithHostDrawnChatLabels } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries-diff'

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
    browserAnnotationsByPageId: {},
    browserAnnotationMarkerIdsByPageId: {},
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
    localStructuredSessionVersionByWorktree.clear()
    localStructuredSessionEpochHistoryByWorktree.clear()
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

  it('applies agent-only drawn chat updates, preserves switched local agent across layout frames, and keeps only the final accepted agent in batched drawn frames', () => {
    const localChat: Tab = {
      ...unifiedTab(WT, CHAT_TAB_ID, 'group-local', 'agent-session', 'sess-home'),
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      label: 'Home Chat',
      agentSessionAgent: 'claude'
    }
    const baseSnap = {
      worktree: WT,
      publicationEpoch: 'epoch-1',
      activeGroupId: 'group-local',
      activeTabId: CHAT_TAB_ID,
      activeTabType: 'agent-session' as const
    }
    const baseTab = {
      type: 'agent-session' as const,
      id: CHAT_TAB_ID,
      sessionId: 'sess-home',
      title: 'Home Chat',
      isActive: true
    }
    const snap = (v: number, agent: 'claude' | 'codex' | 'antigravity', nav?: 'follow') => ({
      ...baseSnap,
      snapshotVersion: v,
      ...(nav ? { navigationIntent: nav } : {}),
      tabs: [{ ...baseTab, agent }]
    })
    const expectedAg = [
      { worktreeId: WT, tabId: CHAT_TAB_ID, label: 'Home Chat', agentSessionAgent: 'antigravity' }
    ]
    const changes = drawnChatLabelChanges([localChat], snap(2, 'antigravity'))
    expect(changes).toEqual(expectedAg)
    const patchedTabs = patchTabLabels({ [WT]: [localChat] }, changes)
    const patchedBaseline = patchUnifiedTabsWithHostDrawnChatLabels({ [WT]: [localChat] }, changes)
    expect(patchedTabs?.unifiedTabsByWorktree[WT]?.[0]?.agentSessionAgent).toBe('antigravity')
    expect(patchTabLabels(patchedTabs!.unifiedTabsByWorktree, changes)).toBeNull()
    expect(patchedBaseline).toEqual({ [WT]: [{ ...localChat, agentSessionAgent: 'antigravity' }] })
    expect(patchUnifiedTabsWithHostDrawnChatLabels(patchedBaseline, changes)).toBeNull()

    const switched = patchedTabs!.unifiedTabsByWorktree[WT]![0]!
    const patchFrom = (cur: Tab, inc: Tab) =>
      buildLayoutFrameStorePatch(
        { ...storeState({}), unifiedTabsByWorktree: { [WT]: [cur] } },
        { ...frame({}), unifiedTabsByWorktree: { [WT]: [inc] } },
        [WT]
      ).unifiedTabsByWorktree
    expect(patchFrom(switched, { ...localChat })).toBeUndefined()
    expect(patchFrom(switched, { ...localChat, sortOrder: 1 })?.[WT]?.[0]).toMatchObject({
      sortOrder: 1,
      agentSessionAgent: 'antigravity'
    })
    const remote = { executionHostId: 'runtime:env-1' as const }
    const remRes = patchFrom({ ...switched, ...remote }, { ...localChat, ...remote })
    expect(remRes?.[WT]?.[0]?.agentSessionAgent).toBe('claude')

    const drawnState = {
      ...useAppStore.getInitialState(),
      activeWorktreeId: WT,
      unifiedTabsByWorktree: { [WT]: [localChat] }
    }
    const runBatch = (snaps: ReturnType<typeof snap>[], now: number) => {
      const out: DrawnChatLabel[] = []
      applyLocalStructuredSessionTabSnapshots(drawnState, snaps, undefined, now, {
        framesDraw: () => true,
        onDrawnChatLabel: (c) => out.push(c)
      })
      return out
    }
    expect(runBatch([snap(3, 'codex', 'follow'), snap(4, 'claude')], 1)).toEqual([])
    const win = runBatch([snap(5, 'codex', 'follow'), snap(6, 'antigravity'), snap(4, 'claude')], 2)
    expect(win).toEqual(expectedAg)
  })
})
