import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/chat-pane-address'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { applyLayoutCommand } from '#shared/workspace-layout/workspace-layout-commands'
import { loadWorkspaceLayoutWithoutReport } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-save'
import { admitPaneToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { placeTabBeforeSavedSibling } from '../../terminal/launch/awaited-agent-tab-placement'
import {
  inCallerTabGroup,
  resolveCallerTabPlacement
} from '../../terminal/launch/caller-pane-placement'
import {
  AgentLaunchedTabTracker,
  agentLaunchedTabTrackerFor,
  agentLauncherFromRpcContext,
  resolveAgentLauncherTabPlacement,
  resolveAgentLauncherTabPlacementFromState,
  workerStartLauncher
} from './agent-launched-tab-placement'
import { chatTabLayoutCommand } from '../chat/agent-session-tab-layout'

const WORKTREE_ID = 'repo-1::/tmp/repo-1'
const OTHER_WORKTREE_ID = 'repo-1::/tmp/repo-1-child'
const GROUP_1 = 'group-1'
const GROUP_2 = 'group-2'
const COORD_SESSION_ID = '11111111-1111-4111-8111-111111111111'
const COORD_CHAT_TAB_ID = structuredAgentSessionTabId(COORD_SESSION_ID)
const COORD_TERM_TAB_ID = '22222222-2222-4222-8222-222222222222'
const COORD_TERM_LEAF_ID = '33333333-3333-4333-8333-333333333333'
const OTHER_1 = '44444444-4444-4444-8444-444444444444'
const OTHER_2 = '55555555-5555-4555-8555-555555555555'
const OTHER_GROUP_TAB = '66666666-6666-4666-8666-666666666666'

function makeSession(args: {
  groups: { id: string; tabOrder: string[]; activeTabId?: string | null }[]
  activeGroupId?: string
  activeTabId?: string
  pinnedIds?: readonly string[]
  chatSessions?: readonly { tabId: string; sessionId: string }[]
  terminalLeaves?: Record<string, string>
  worktreeId?: string
}): WorkspaceSessionState {
  const worktreeId = args.worktreeId ?? WORKTREE_ID
  const pinned = new Set(args.pinnedIds ?? [])
  const chatByTabId = new Map((args.chatSessions ?? []).map((entry) => [entry.tabId, entry]))
  const unifiedTabs: Tab[] = args.groups.flatMap((group) =>
    group.tabOrder.map((tabId, sortOrder): Tab => {
      const chat = chatByTabId.get(tabId)
      if (chat) {
        return {
          id: tabId,
          entityId: chat.sessionId,
          groupId: group.id,
          worktreeId,
          contentType: 'agent-session',
          label: 'Chat',
          customLabel: null,
          color: null,
          createdAt: 1,
          sortOrder,
          isPinned: pinned.has(tabId)
        }
      }
      return {
        id: tabId,
        entityId: tabId,
        groupId: group.id,
        worktreeId,
        contentType: 'terminal',
        label: 'Terminal',
        customLabel: null,
        color: null,
        createdAt: 1,
        sortOrder,
        isPinned: pinned.has(tabId)
      }
    })
  )
  const terminalTabs = unifiedTabs
    .filter((tab) => tab.contentType === 'terminal')
    .map((tab) => ({
      id: tab.id,
      ptyId: null,
      worktreeId,
      title: 'Terminal',
      customTitle: null,
      color: null,
      sortOrder: tab.sortOrder,
      createdAt: 1
    }))
  const terminalLayoutsByTabId: NonNullable<WorkspaceSessionState['terminalLayoutsByTabId']> = {}
  for (const tab of terminalTabs) {
    const leafId = args.terminalLeaves?.[tab.id] ?? `leaf-${tab.id}`
    terminalLayoutsByTabId[tab.id] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null
    }
  }
  return {
    activeRepoId: null,
    activeWorktreeId: worktreeId,
    activeTabId: args.activeTabId ?? null,
    activeTabIdByWorktree: args.activeTabId ? { [worktreeId]: args.activeTabId } : {},
    activeGroupIdByWorktree: args.activeGroupId ? { [worktreeId]: args.activeGroupId } : {},
    tabsByWorktree: { [worktreeId]: terminalTabs },
    terminalLayoutsByTabId,
    unifiedTabs: { [worktreeId]: unifiedTabs },
    tabGroups: {
      [worktreeId]: args.groups.map((group) => ({
        id: group.id,
        worktreeId,
        activeTabId: group.activeTabId ?? group.tabOrder[0] ?? null,
        tabOrder: [...group.tabOrder]
      }))
    }
  }
}

function applyChatOpen(
  session: WorkspaceSessionState,
  worktreeId: string,
  sessionId: string,
  placement: { groupId?: string; afterTabId?: string } | undefined
): WorkspaceSessionState {
  const loaded = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    session,
    nameBasedLoadContext()
  )
  const tabId = structuredAgentSessionTabId(sessionId)
  const command = chatTabLayoutCommand(
    loaded.layout.workspaces[worktreeId],
    loaded.desktopView.activeGroupIdByWorktree?.[worktreeId],
    worktreeId,
    { open: { sessionId, agent: 'claude', tabId, placement } }
  )
  expect(command).not.toBeNull()
  const applied = applyLayoutCommand(loaded.layout, command!, {
    mintId: () => tabId,
    mintLeafId: () => 'unused-leaf',
    now: () => 10
  })
  expect(applied.ok).toBe(true)
  return applied.ok ? saveWorkspaceLayout({ ...loaded, layout: applied.model }) : session
}

function applyTerminalOpen(
  session: WorkspaceSessionState,
  worktreeId: string,
  tabId: string,
  leafId: string,
  placement: { groupId?: string; afterTabId?: string } | undefined
): WorkspaceSessionState {
  const change = admitPaneToSession(LOCAL_EXECUTION_HOST_ID, session, {
    type: 'createTerminalTab',
    workspace: worktreeId,
    tabId,
    leafId,
    ...(placement?.groupId ? { groupId: placement.groupId } : {}),
    ...(placement?.afterTabId ? { afterTabId: placement.afterTabId } : {})
  })
  expect(change.value).toBe('admitted')
  return change.session ?? session
}

function groupOrder(session: WorkspaceSessionState, groupId: string, worktreeId = WORKTREE_ID) {
  return session.tabGroups?.[worktreeId]?.find((group) => group.id === groupId)?.tabOrder
}

describe('agent-launched tab placement', () => {
  it('inserts immediately after the coordinator tab without stealing focus from another active tab', () => {
    const tracker = new AgentLaunchedTabTracker()
    const session = makeSession({
      groups: [
        { id: GROUP_1, tabOrder: [COORD_CHAT_TAB_ID, OTHER_1, OTHER_2], activeTabId: OTHER_2 }
      ],
      activeGroupId: GROUP_1,
      activeTabId: OTHER_2,
      chatSessions: [{ tabId: COORD_CHAT_TAB_ID, sessionId: COORD_SESSION_ID }]
    })

    const placement = resolveAgentLauncherTabPlacementFromState(
      session,
      WORKTREE_ID,
      { agentSessionId: COORD_SESSION_ID },
      tracker
    )
    expect(placement).toEqual({
      groupId: GROUP_1,
      afterTabId: COORD_CHAT_TAB_ID,
      launcherTabId: COORD_CHAT_TAB_ID
    })

    const worker1SessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const worker1TabId = structuredAgentSessionTabId(worker1SessionId)
    const next = applyChatOpen(session, WORKTREE_ID, worker1SessionId, placement)

    expect(groupOrder(next, GROUP_1)).toEqual([COORD_CHAT_TAB_ID, worker1TabId, OTHER_1, OTHER_2])
    expect(next.tabGroups?.[WORKTREE_ID]?.[0]?.activeTabId).toBe(OTHER_2)
    expect(next.activeTabIdByWorktree?.[WORKTREE_ID]).toBe(OTHER_2)
  })

  it('places sequential launches from the same coordinator in launch order across chat and terminal tabs', () => {
    const tracker = new AgentLaunchedTabTracker()
    let session = makeSession({
      groups: [
        { id: GROUP_1, tabOrder: [COORD_CHAT_TAB_ID, OTHER_1, OTHER_2], activeTabId: OTHER_2 },
        { id: GROUP_2, tabOrder: [OTHER_GROUP_TAB], activeTabId: OTHER_GROUP_TAB }
      ],
      activeGroupId: GROUP_2,
      activeTabId: OTHER_GROUP_TAB,
      chatSessions: [{ tabId: COORD_CHAT_TAB_ID, sessionId: COORD_SESSION_ID }]
    })

    const w1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
    const w1Tab = structuredAgentSessionTabId(w1)
    const p1 = resolveAgentLauncherTabPlacementFromState(
      session,
      WORKTREE_ID,
      { agentSessionId: COORD_SESSION_ID },
      tracker
    )
    expect(p1).toEqual({
      groupId: GROUP_1,
      afterTabId: COORD_CHAT_TAB_ID,
      launcherTabId: COORD_CHAT_TAB_ID
    })
    session = applyChatOpen(session, WORKTREE_ID, w1, p1)
    tracker.recordChat(w1, p1!.launcherTabId)

    const w2Tab = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'
    const p2 = resolveAgentLauncherTabPlacementFromState(
      session,
      WORKTREE_ID,
      { agentSessionId: COORD_SESSION_ID },
      tracker
    )
    expect(p2).toEqual({
      groupId: GROUP_1,
      afterTabId: w1Tab,
      launcherTabId: COORD_CHAT_TAB_ID
    })
    session = applyTerminalOpen(session, WORKTREE_ID, w2Tab, 'leaf-w2', p2)
    tracker.record(w2Tab, p2!.launcherTabId)

    const w3 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3'
    const w3Tab = structuredAgentSessionTabId(w3)
    const p3 = resolveAgentLauncherTabPlacementFromState(
      session,
      WORKTREE_ID,
      { agentSessionId: COORD_SESSION_ID },
      tracker
    )
    expect(p3).toEqual({
      groupId: GROUP_1,
      afterTabId: w2Tab,
      launcherTabId: COORD_CHAT_TAB_ID
    })
    session = applyChatOpen(session, WORKTREE_ID, w3, p3)
    tracker.recordChat(w3, p3!.launcherTabId)

    expect(groupOrder(session, GROUP_1)).toEqual([
      COORD_CHAT_TAB_ID,
      w1Tab,
      w2Tab,
      w3Tab,
      OTHER_1,
      OTHER_2
    ])
    expect(groupOrder(session, GROUP_2)).toEqual([OTHER_GROUP_TAB])
    expect(session.activeGroupIdByWorktree?.[WORKTREE_ID]).toBe(GROUP_2)
  })

  it('keeps helper tabs grouped with their worker and places subsequent coordinator launches after them', () => {
    const tracker = new AgentLaunchedTabTracker()
    let session = makeSession({
      groups: [{ id: GROUP_1, tabOrder: [COORD_CHAT_TAB_ID, OTHER_1] }],
      chatSessions: [{ tabId: COORD_CHAT_TAB_ID, sessionId: COORD_SESSION_ID }]
    })

    const w1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
    const w1Tab = structuredAgentSessionTabId(w1)
    const p1 = resolveAgentLauncherTabPlacementFromState(
      session,
      WORKTREE_ID,
      { agentSessionId: COORD_SESSION_ID },
      tracker
    )
    session = applyChatOpen(session, WORKTREE_ID, w1, p1)
    tracker.recordChat(w1, p1!.launcherTabId)

    // Worker 1 launches a helper terminal tab right after Worker 1.
    const helperTab = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1'
    const pHelper = resolveAgentLauncherTabPlacementFromState(
      session,
      WORKTREE_ID,
      { agentSessionId: w1 },
      tracker
    )
    expect(pHelper).toEqual({ groupId: GROUP_1, afterTabId: w1Tab, launcherTabId: w1Tab })
    session = applyTerminalOpen(session, WORKTREE_ID, helperTab, 'leaf-helper', pHelper)
    tracker.record(helperTab, pHelper!.launcherTabId)

    // Coordinator launches Worker 2: lands after [w1, helperTab] rather than splitting w1 from its helper.
    const w2Tab = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'
    const p2 = resolveAgentLauncherTabPlacementFromState(
      session,
      WORKTREE_ID,
      { agentSessionId: COORD_SESSION_ID },
      tracker
    )
    expect(p2).toEqual({
      groupId: GROUP_1,
      afterTabId: helperTab,
      launcherTabId: COORD_CHAT_TAB_ID
    })
    session = applyTerminalOpen(session, WORKTREE_ID, w2Tab, 'leaf-w2', p2)
    expect(groupOrder(session, GROUP_1)).toEqual([
      COORD_CHAT_TAB_ID,
      w1Tab,
      helperTab,
      w2Tab,
      OTHER_1
    ])
  })

  it('handles closed or dragged intermediate launched tabs without jumping groups or reversing order', () => {
    const tracker = new AgentLaunchedTabTracker()
    const w1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
    const w2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'
    tracker.record(w1, COORD_TERM_TAB_ID)
    tracker.record(w2, COORD_TERM_TAB_ID)

    // Case 1: worker 1 was closed, worker 2 remains contiguous after coordinator.
    const afterCloseW1 = makeSession({
      groups: [{ id: GROUP_1, tabOrder: [COORD_TERM_TAB_ID, w2, OTHER_1, OTHER_2] }],
      terminalLeaves: { [COORD_TERM_TAB_ID]: COORD_TERM_LEAF_ID }
    })
    expect(
      resolveAgentLauncherTabPlacementFromState(
        afterCloseW1,
        WORKTREE_ID,
        { paneKey: `${COORD_TERM_TAB_ID}:${COORD_TERM_LEAF_ID}` },
        tracker
      )
    ).toEqual({ groupId: GROUP_1, afterTabId: w2, launcherTabId: COORD_TERM_TAB_ID })

    // Case 2: worker 1 and worker 2 were dragged to another group; launch stays in coordinator's group.
    const afterDragOtherGroup = makeSession({
      groups: [
        { id: GROUP_1, tabOrder: [COORD_TERM_TAB_ID, OTHER_1, OTHER_2] },
        { id: GROUP_2, tabOrder: [w1, w2] }
      ],
      terminalLeaves: { [COORD_TERM_TAB_ID]: COORD_TERM_LEAF_ID }
    })
    expect(
      resolveAgentLauncherTabPlacementFromState(
        afterDragOtherGroup,
        WORKTREE_ID,
        { paneKey: `${COORD_TERM_TAB_ID}:${COORD_TERM_LEAF_ID}` },
        tracker
      )
    ).toEqual({ groupId: GROUP_1, afterTabId: COORD_TERM_TAB_ID, launcherTabId: COORD_TERM_TAB_ID })

    // Case 3: worker 1 was dragged to the end of coordinator's group; launch stays right after coordinator.
    const afterDragToEnd = makeSession({
      groups: [{ id: GROUP_1, tabOrder: [COORD_TERM_TAB_ID, OTHER_1, OTHER_2, w1] }],
      terminalLeaves: { [COORD_TERM_TAB_ID]: COORD_TERM_LEAF_ID }
    })
    expect(
      resolveAgentLauncherTabPlacementFromState(
        afterDragToEnd,
        WORKTREE_ID,
        { paneKey: `${COORD_TERM_TAB_ID}:${COORD_TERM_LEAF_ID}` },
        tracker
      )
    ).toEqual({ groupId: GROUP_1, afterTabId: COORD_TERM_TAB_ID, launcherTabId: COORD_TERM_TAB_ID })
  })

  it('keeps sequential launches in launch order when the coordinator tab is pinned', () => {
    const tracker = new AgentLaunchedTabTracker()
    let session = makeSession({
      groups: [{ id: GROUP_1, tabOrder: [COORD_CHAT_TAB_ID, OTHER_1, OTHER_2] }],
      pinnedIds: [COORD_CHAT_TAB_ID, OTHER_1],
      chatSessions: [{ tabId: COORD_CHAT_TAB_ID, sessionId: COORD_SESSION_ID }]
    })

    const w1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
    const w1Tab = structuredAgentSessionTabId(w1)
    const p1 = resolveAgentLauncherTabPlacementFromState(
      session,
      WORKTREE_ID,
      { agentSessionId: COORD_SESSION_ID },
      tracker
    )
    session = applyChatOpen(session, WORKTREE_ID, w1, p1)
    tracker.recordChat(w1, p1!.launcherTabId)
    expect(groupOrder(session, GROUP_1)).toEqual([COORD_CHAT_TAB_ID, OTHER_1, w1Tab, OTHER_2])

    const w2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'
    const w2Tab = structuredAgentSessionTabId(w2)
    const p2 = resolveAgentLauncherTabPlacementFromState(
      session,
      WORKTREE_ID,
      { agentSessionId: COORD_SESSION_ID },
      tracker
    )
    expect(p2).toEqual({ groupId: GROUP_1, afterTabId: w1Tab, launcherTabId: COORD_CHAT_TAB_ID })
    session = applyChatOpen(session, WORKTREE_ID, w2, p2)
    expect(groupOrder(session, GROUP_1)).toEqual([
      COORD_CHAT_TAB_ID,
      OTHER_1,
      w1Tab,
      w2Tab,
      OTHER_2
    ])
  })

  it('follows a terminal pane leaf after the pane was moved to another tab', () => {
    const tracker = new AgentLaunchedTabTracker()
    const movedTabId = '77777777-7777-4777-8777-777777777777'
    const session = makeSession({
      groups: [
        { id: GROUP_1, tabOrder: [COORD_TERM_TAB_ID, OTHER_1] },
        { id: GROUP_2, tabOrder: [movedTabId, OTHER_2] }
      ],
      terminalLeaves: {
        [COORD_TERM_TAB_ID]: 'other-leaf',
        [movedTabId]: COORD_TERM_LEAF_ID
      }
    })

    expect(
      resolveAgentLauncherTabPlacementFromState(
        session,
        WORKTREE_ID,
        { paneKey: `${COORD_TERM_TAB_ID}:${COORD_TERM_LEAF_ID}` },
        tracker
      )
    ).toEqual({ groupId: GROUP_2, afterTabId: movedTabId, launcherTabId: movedTabId })
  })

  it('falls back cleanly when launcher is external, missing, or in another workspace', () => {
    const tracker = new AgentLaunchedTabTracker()
    const session = makeSession({
      groups: [{ id: GROUP_1, tabOrder: [OTHER_1, OTHER_2] }]
    })

    expect(
      resolveAgentLauncherTabPlacementFromState(session, WORKTREE_ID, undefined, tracker)
    ).toBeUndefined()
    expect(
      resolveAgentLauncherTabPlacementFromState(
        session,
        WORKTREE_ID,
        { agentSessionId: COORD_SESSION_ID },
        tracker
      )
    ).toBeUndefined()
    expect(
      resolveAgentLauncherTabPlacementFromState(
        session,
        OTHER_WORKTREE_ID,
        { paneKey: `${OTHER_1}:leaf-${OTHER_1}` },
        tracker
      )
    ).toBeUndefined()
  })

  it('preserves explicit placement and resolves both terminal and chat callers for terminal create', () => {
    const tracker = new AgentLaunchedTabTracker()
    const session = makeSession({
      groups: [
        { id: GROUP_1, tabOrder: [COORD_TERM_TAB_ID, COORD_CHAT_TAB_ID, OTHER_1] },
        { id: GROUP_2, tabOrder: [OTHER_GROUP_TAB] }
      ],
      chatSessions: [{ tabId: COORD_CHAT_TAB_ID, sessionId: COORD_SESSION_ID }],
      terminalLeaves: { [COORD_TERM_TAB_ID]: COORD_TERM_LEAF_ID }
    })

    // Explicit UI/caller placement wins untouched.
    const explicit = inCallerTabGroup(
      session,
      WORKTREE_ID,
      {
        callerPaneKey: `${COORD_TERM_TAB_ID}:${COORD_TERM_LEAF_ID}`,
        targetGroupId: GROUP_2,
        afterTabId: OTHER_GROUP_TAB
      },
      tracker
    )
    expect(explicit.targetGroupId).toBe(GROUP_2)
    expect(explicit.afterTabId).toBe(OTHER_GROUP_TAB)

    // Inferred terminal-agent placement sets both targetGroupId and afterTabId.
    const inferredTerminal = resolveCallerTabPlacement(
      session,
      WORKTREE_ID,
      { callerPaneKey: `${COORD_TERM_TAB_ID}:${COORD_TERM_LEAF_ID}` },
      tracker
    )
    expect(inferredTerminal.opts.targetGroupId).toBe(GROUP_1)
    expect(inferredTerminal.opts.afterTabId).toBe(COORD_TERM_TAB_ID)
    expect(inferredTerminal.launcherTabId).toBe(COORD_TERM_TAB_ID)

    // Inferred chat-agent placement (e.g. chat agent running `orca terminal create`) anchors after the chat tab.
    const inferredChat = resolveCallerTabPlacement(
      session,
      WORKTREE_ID,
      { callerAgentSessionId: COORD_SESSION_ID },
      tracker
    )
    expect(inferredChat.opts.targetGroupId).toBe(GROUP_1)
    expect(inferredChat.opts.afterTabId).toBe(COORD_CHAT_TAB_ID)
    expect(inferredChat.launcherTabId).toBe(COORD_CHAT_TAB_ID)
  })

  it('keeps split-pane admission untouched in the same tab without creating a new tab', () => {
    const session = makeSession({
      groups: [{ id: GROUP_1, tabOrder: [COORD_TERM_TAB_ID, OTHER_1] }],
      terminalLeaves: { [COORD_TERM_TAB_ID]: COORD_TERM_LEAF_ID }
    })
    const change = admitPaneToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'splitPane',
      workspace: WORKTREE_ID,
      tabId: COORD_TERM_TAB_ID,
      leafId: COORD_TERM_LEAF_ID,
      direction: 'horizontal',
      newLeafId: 'leaf-split-1'
    })
    expect(change.value).toBe('admitted')
    expect(groupOrder(change.session ?? session, GROUP_1)).toEqual([COORD_TERM_TAB_ID, OTHER_1])
  })

  it('shares launch-order tracking per runtime across agent launch, worker-start, and terminal create', () => {
    let session = makeSession({
      groups: [{ id: GROUP_1, tabOrder: [COORD_CHAT_TAB_ID, OTHER_1] }],
      chatSessions: [{ tabId: COORD_CHAT_TAB_ID, sessionId: COORD_SESSION_ID }]
    })
    const runtime = {
      parts: {
        sessions: { getWorkspaceSessionForWorktree: () => session },
        tabs: { mobileSessionTabsByWorktree: { get: () => undefined } },
        records: { getTerminalPaneKey: () => null }
      }
    }
    const tracker = agentLaunchedTabTrackerFor(runtime)

    // Launch 1 (chat via worker-start / agent launch)
    const w1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
    const w1Tab = structuredAgentSessionTabId(w1)
    const p1 = resolveAgentLauncherTabPlacement(runtime, WORKTREE_ID, {
      agentSessionId: COORD_SESSION_ID
    })
    expect(p1?.afterTabId).toBe(COORD_CHAT_TAB_ID)
    session = applyChatOpen(session, WORKTREE_ID, w1, p1)
    tracker.recordChat(w1, p1!.launcherTabId)

    // Launch 2 (terminal via terminal create / agent launch) sees Launch 1 in the shared runtime tracker.
    const w2Tab = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'
    const p2 = resolveAgentLauncherTabPlacement(runtime, WORKTREE_ID, {
      agentSessionId: COORD_SESSION_ID
    })
    expect(p2?.afterTabId).toBe(w1Tab)
    session = applyTerminalOpen(session, WORKTREE_ID, w2Tab, 'leaf-w2', p2)
    tracker.record(w2Tab, p2!.launcherTabId)

    expect(groupOrder(session, GROUP_1)).toEqual([COORD_CHAT_TAB_ID, w1Tab, w2Tab, OTHER_1])
  })

  it('resolves RPC and worker-start launcher identities while ignoring paired/desktop/peer callers', () => {
    const records = {
      getTerminalPaneKey: vi.fn((handle: string) =>
        handle === 'term-coord' ? `${COORD_TERM_TAB_ID}:${COORD_TERM_LEAF_ID}` : null
      )
    }

    // Local CLI chat caller
    expect(
      agentLauncherFromRpcContext(
        {
          caller: { kind: 'local-cli' },
          orchestrationCompatibilityEvidence: { agentSessionId: COORD_SESSION_ID },
          runtime: { parts: { records } }
        },
        undefined
      )
    ).toEqual({ agentSessionId: COORD_SESSION_ID })

    // Local CLI terminal caller via handle fallback
    expect(
      agentLauncherFromRpcContext(
        {
          caller: { kind: 'local-cli' },
          orchestrationCompatibilityEvidence: { terminalHandle: 'term-coord' },
          runtime: { parts: { records } }
        },
        undefined
      )
    ).toEqual({
      paneKey: `${COORD_TERM_TAB_ID}:${COORD_TERM_LEAF_ID}`,
      terminalHandle: 'term-coord'
    })

    // Paired device, desktop UI, and remote SSH callers produce no inferred agent launcher.
    expect(
      agentLauncherFromRpcContext({
        caller: { kind: 'paired-device' },
        clientKind: 'mobile',
        orchestrationCompatibilityEvidence: { agentSessionId: COORD_SESSION_ID },
        runtime: { parts: { records } }
      })
    ).toBeUndefined()
    expect(
      agentLauncherFromRpcContext({
        caller: { kind: 'desktop' },
        orchestrationCompatibilityEvidence: { agentSessionId: COORD_SESSION_ID },
        runtime: { parts: { records } }
      })
    ).toBeUndefined()
    expect(
      agentLauncherFromRpcContext({
        caller: { kind: 'local-cli' },
        orchestrationCompatibilityEvidence: {
          paneKey: `${COORD_TERM_TAB_ID}:${COORD_TERM_LEAF_ID}`,
          host: {
            kind: 'ssh',
            targetId: 'ssh-1',
            connectionIncarnation: 'inc-1',
            attachmentId: 'att-1'
          }
        },
        runtime: { parts: { records } }
      })
    ).toBeUndefined()

    // worker-start launcher: chat coordinator, terminal coordinator, and peer coordinator ignored.
    expect(
      workerStartLauncher({ parts: { records } }, `orca_session_id:${COORD_SESSION_ID}`, null, {
        sessionId: COORD_SESSION_ID
      })
    ).toEqual({ agentSessionId: COORD_SESSION_ID })

    expect(
      workerStartLauncher(
        { parts: { records } },
        'term-coord',
        {
          paneKey: `${COORD_TERM_TAB_ID}:${COORD_TERM_LEAF_ID}`,
          terminalHandle: 'term-coord',
          orcaSessionId: null
        },
        undefined
      )
    ).toEqual({
      paneKey: `${COORD_TERM_TAB_ID}:${COORD_TERM_LEAF_ID}`,
      terminalHandle: 'term-coord'
    })

    expect(
      workerStartLauncher({ parts: { records } }, 'peer:conv-1', null, { kind: 'peer' })
    ).toBeUndefined()
  })

  it('orders mobile session tab snapshots before the first visible saved sibling even when an editor sits in between', () => {
    const groups = [{ tabOrder: [COORD_TERM_TAB_ID, OTHER_1, 'worker-1'] }]
    const savedGroups = [{ tabOrder: [COORD_TERM_TAB_ID, 'worker-1', 'editor-tab', OTHER_1] }]
    placeTabBeforeSavedSibling(groups, savedGroups, 'worker-1')
    expect(groups[0]?.tabOrder).toEqual([COORD_TERM_TAB_ID, 'worker-1', OTHER_1])
  })
})
