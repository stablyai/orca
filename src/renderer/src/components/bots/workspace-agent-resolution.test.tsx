// @vitest-environment happy-dom

import type React from 'react'
import { act, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots, readBots } from '@/lib/bot-catalog-snapshot'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { useTeammateViewMirror } from '@/runtime/teammate-view/teammate-view-mirror'
import { endTeammateView, viewTeammateWorkspace } from '@/runtime/teammate-view/teammate-view-owner'
import { teammateViewOwner } from '@/runtime/teammate-view/teammate-view-owner-name'
import { findPinnedHomeTabId } from '../tab-bar/model/pinned-home-tab'
import type { TabBarItem } from '../tab-bar/model/tab-bar-item-model'
import { canCloseChatPane } from '../native-chat/pane/actions/use-structured-chat-pane-actions'
import { BotHomeChat } from './BotHomeChat'
import { BotChatTreeGroup } from './BotChatTreeGroup'
import { displayedTabOrder, homeBotLookupFor } from './bot-home-tab-order'
import { openBotSession } from './bot-session-open'
import { findBotByWorkspace, isBotChatTab } from './bot-workspace'
import { useBotNewChatLaunch } from './use-bot-new-chat-launch'
import {
  newWorkspaceHomeChat,
  openWorkspaceHomeTab,
  startWorkspaceAgentSession
} from './workspace-agent-actions'
import {
  resolveWorkspaceAgent,
  TEAMMATE_WORKSPACE_ACTION_UNAVAILABLE
} from './workspace-agent-resolution'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import {
  isBotHomeTab,
  isBotSideChatTab,
  isHostedBotChatTab,
  workspaceHomeSessionId
} from '../../../../shared/bots/bot-home-tab'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'

const FOLDER_ID = 'home-1'
const HOME = folderWorkspaceKey(FOLDER_ID)
const AGENT_ID = 'agent-1'
const MATE_ACCOUNT_ID = 'acct-mate'
const VIEW = personWorkspaceKey({
  folderWorkspaceId: FOLDER_ID,
  botId: AGENT_ID,
  accountId: MATE_ACCOUNT_ID
})
const OWNER_HOME_SESSION = 'owner-home-session'
const MATE_HOME_SESSION = 'mate-home-session'
const MATE_SIDE_SESSION = 'mate-side-session'
const OWNER_SIDE_SESSION = 'owner-side-session'

function makeAgent(overrides: Partial<Bot> = {}): Bot {
  return {
    id: AGENT_ID,
    name: 'Atlas',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'atlas',
    folderWorkspaceId: FOLDER_ID,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    shares: [
      {
        kind: 'account',
        shareId: 'share-1',
        accountId: MATE_ACCOUNT_ID,
        name: 'Maya',
        email: 'maya@example.com',
        addedAt: 1,
        homeSessionId: MATE_HOME_SESSION
      }
    ],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: OWNER_HOME_SESSION,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

type ChatTab = Tab & { contentType: 'agent-session' }

function makeChatTab(
  worktreeId: string,
  sessionId: string,
  overrides: Partial<ChatTab> = {}
): ChatTab {
  return {
    id: `structured-agent-session-${sessionId}`,
    entityId: sessionId,
    groupId: `group-${worktreeId}`,
    worktreeId,
    contentType: 'agent-session',
    label: sessionId,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    agentSessionAgent: 'claude',
    ...overrides
  }
}

function makeChatTreeRow(overrides: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId: MATE_SIDE_SESSION,
    title: 'Side chat',
    origin: 'side',
    live: 'idle',
    lastActiveAt: 100,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...overrides
  }
}

function toTabBarItem(tab: Tab): TabBarItem {
  if (tab.contentType !== 'agent-session') {
    throw new Error(`Expected agent-session tab, got ${tab.contentType}`)
  }
  return {
    type: 'agent-session',
    id: tab.id,
    unifiedTabId: tab.id,
    isPinned: tab.isPinned === true,
    data: { ...tab, contentType: 'agent-session' }
  }
}

function withConfirmProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <ConfirmationDialogProvider>{children}</ConfirmationDialogProvider>
}

function seedOwnerHomeInStore(): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  const ownerHomeTab = makeChatTab(HOME, OWNER_HOME_SESSION, { isPinned: true })
  const ownerSideTab = makeChatTab(HOME, OWNER_SIDE_SESSION)
  useAppStore.setState({
    workspaceSessionReady: true,
    activeView: 'terminal',
    activeWorktreeId: HOME,
    activeWorkspaceKey: HOME,
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    settings: createGlobalSettingsFixture({
      botsEnabled: true,
      skipNewHomeChatConfirm: true
    }),
    unifiedTabsByWorktree: {
      [HOME]: [ownerHomeTab, ownerSideTab]
    },
    groupsByWorktree: {
      [HOME]: [
        {
          id: ownerHomeTab.groupId,
          worktreeId: HOME,
          activeTabId: ownerHomeTab.id,
          tabOrder: [ownerHomeTab.id, ownerSideTab.id]
        }
      ]
    },
    activeGroupIdByWorktree: { [HOME]: ownerHomeTab.groupId },
    activeTabIdByWorktree: { [HOME]: ownerHomeTab.id },
    activeTabTypeByWorktree: { [HOME]: 'agent-session' },
    activeTabId: ownerHomeTab.id
  })
}

async function enterTeammateViewWithChats(
  runtimeCall: ReturnType<typeof vi.fn>
): Promise<{ leave: () => void }> {
  let push: ((response: unknown) => void) | null = null
  setLocalRuntimeCapabilitiesForTests([SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY])
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      ...window.api?.runtime,
      call: runtimeCall,
      subscribe: vi.fn(async (_request: unknown, onResponse: (response: unknown) => void) => {
        push = onResponse
        return { unsubscribe: vi.fn() }
      })
    }
  })
  const agent = makeAgent()
  publishBots([agent])
  const { unmount } = renderHook(() => useTeammateViewMirror())
  act(() => viewTeammateWorkspace(agent, MATE_ACCOUNT_ID, 'people-row'))
  await vi.waitFor(() => expect(push).not.toBeNull())
  // Raw frame puts owner's Home and a side chat BEFORE the teammate's Home to prove pinning/order.
  act(() =>
    push?.({
      ok: true,
      result: {
        type: 'snapshot',
        worktree: HOME,
        publicationEpoch: 'renderer:epoch-1',
        snapshotVersion: 1,
        activeGroupId: 'g-mate',
        activeTabId: `agent-session:${OWNER_HOME_SESSION}`,
        activeTabType: 'agent-session',
        tabGroups: [
          {
            id: 'g-mate',
            activeTabId: `agent-session:${OWNER_HOME_SESSION}`,
            tabOrder: [
              `agent-session:${OWNER_HOME_SESSION}`,
              `agent-session:${MATE_SIDE_SESSION}`,
              `agent-session:${MATE_HOME_SESSION}`
            ]
          }
        ],
        tabs: [
          {
            type: 'agent-session',
            id: `agent-session:${OWNER_HOME_SESSION}`,
            sessionId: OWNER_HOME_SESSION,
            title: "Owner's Home",
            agent: 'claude',
            isActive: true
          },
          {
            type: 'agent-session',
            id: `agent-session:${MATE_SIDE_SESSION}`,
            sessionId: MATE_SIDE_SESSION,
            title: 'Side chat',
            agent: 'claude',
            isActive: false
          },
          {
            type: 'agent-session',
            id: `agent-session:${MATE_HOME_SESSION}`,
            sessionId: MATE_HOME_SESSION,
            title: 'Home',
            agent: 'claude',
            isActive: false,
            isPinned: true
          }
        ]
      }
    })
  )
  expect(useAppStore.getState().activeWorktreeId).toBe(VIEW)
  return {
    leave: () => {
      act(() => endTeammateView(HOME, 'back'))
      unmount()
    }
  }
}

afterEach(() => {
  publishBots([])
  useAppStore.setState(useAppStore.getInitialState(), true)
  setLocalRuntimeCapabilitiesForTests([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('workspace-scoped agent resolution', () => {
  it('leaves the owner Home chat and workspace untouched when acting from a viewed teammate workspace', async () => {
    seedOwnerHomeInStore()
    const runtimeCall = vi.fn(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'bots.list') {
        return { ok: true, result: { bots: [makeAgent()], botsEnabled: true } }
      }
      return { ok: true, result: { sessionId: 'should-not-run' } }
    })
    const { leave } = await enterTeammateViewWithChats(runtimeCall)
    try {
      const ownerTabsBefore = structuredClone(useAppStore.getState().unifiedTabsByWorktree[HOME])
      const ownerGroupsBefore = structuredClone(useAppStore.getState().groupsByWorktree[HOME])
      const ownerActiveBefore = useAppStore.getState().activeTabIdByWorktree[HOME]
      const agentInView = findBotByWorkspace(readBots(), VIEW)!
      expect(agentInView.chatSessionId).toBe(MATE_HOME_SESSION)

      // Mounting BotHomeChat in K must never auto-open the owner's Home chat.
      const homeChatMount = render(<BotHomeChat workspaceId={VIEW} />)
      await act(async () => {
        await Promise.resolve()
      })
      homeChatMount.unmount()

      // Direct catalog actions scoped to K fail closed rather than mutating the owner's Home.
      await expect(newWorkspaceHomeChat(agentInView, VIEW)).rejects.toThrow(
        TEAMMATE_WORKSPACE_ACTION_UNAVAILABLE
      )
      await expect(
        startWorkspaceAgentSession(agentInView, { agent: 'codex' }, VIEW)
      ).rejects.toThrow(TEAMMATE_WORKSPACE_ACTION_UNAVAILABLE)

      // + menu hook (New Home Chat and New agent side chat) scoped to K must not touch owner Home.
      const { result } = renderHook(() => useBotNewChatLaunch(agentInView, VIEW), {
        wrapper: withConfirmProvider
      })
      await act(async () => {
        await result.current.newHomeChat()
        result.current.startSideChat('codex')
        await Promise.resolve()
      })

      // Right-sidebar Chats panel clicks while viewing K stay inside K and never mutate owner Home.
      const sideRow = makeChatTreeRow({ chatId: MATE_SIDE_SESSION, title: 'Maya side chat' })
      const mateHomeRow = makeChatTreeRow({
        chatId: MATE_HOME_SESSION,
        title: 'Maya Home',
        origin: 'home'
      })
      const ownerHomeRow = makeChatTreeRow({
        chatId: OWNER_HOME_SESSION,
        title: 'Owner Home',
        origin: 'home'
      })
      const unopenedRow = makeChatTreeRow({ chatId: 'unopened-chat', title: 'Older chat' })
      const panel = render(
        <TooltipProvider>
          <BotChatTreeGroup
            bot={agentInView}
            workspaceId={VIEW}
            chat={sideRow}
            unfolded={false}
            onFold={() => {}}
            loadMore={() => {}}
          />
          <BotChatTreeGroup
            bot={agentInView}
            workspaceId={VIEW}
            chat={mateHomeRow}
            unfolded={false}
            onFold={() => {}}
            loadMore={() => {}}
          />
          <BotChatTreeGroup
            bot={agentInView}
            workspaceId={VIEW}
            chat={ownerHomeRow}
            unfolded={false}
            onFold={() => {}}
            loadMore={() => {}}
          />
          <BotChatTreeGroup
            bot={agentInView}
            workspaceId={VIEW}
            chat={unopenedRow}
            unfolded={false}
            onFold={() => {}}
            loadMore={() => {}}
          />
        </TooltipProvider>
      )
      const activeGroupTabIn = (workspaceId: string): string | null =>
        useAppStore.getState().groupsByWorktree[workspaceId]?.[0]?.activeTabId ?? null

      fireEvent.click(panel.getByRole('button', { name: /Maya side chat/i }))
      expect(useAppStore.getState().activeWorktreeId).toBe(VIEW)
      expect(activeGroupTabIn(VIEW)).toContain(MATE_SIDE_SESSION)

      fireEvent.click(panel.getByRole('button', { name: /Maya Home/i }))
      expect(useAppStore.getState().activeWorktreeId).toBe(VIEW)
      expect(activeGroupTabIn(VIEW)).toContain(MATE_HOME_SESSION)

      fireEvent.click(panel.getByRole('button', { name: /Owner Home/i }))
      expect(useAppStore.getState().activeWorktreeId).toBe(VIEW)
      expect(activeGroupTabIn(VIEW)).toContain(OWNER_HOME_SESSION)

      fireEvent.click(panel.getByRole('button', { name: /Older chat/i }))
      panel.unmount()

      // Zero chat/action RPC calls escaped to the owner's local host, and owner's Home state is untouched.
      const actionCalls = runtimeCall.mock.calls
        .map(([request]) =>
          typeof request === 'object' && request !== null && 'method' in request
            ? String(request.method)
            : ''
        )
        .filter((method) => method !== 'bots.list')
      expect(actionCalls).toEqual([])
      expect(useAppStore.getState().activeWorktreeId).toBe(VIEW)
      expect(useAppStore.getState().unifiedTabsByWorktree[HOME]).toEqual(ownerTabsBefore)
      expect(useAppStore.getState().groupsByWorktree[HOME]).toEqual(ownerGroupsBefore)
      expect(useAppStore.getState().activeTabIdByWorktree[HOME]).toBe(ownerActiveBefore)
      expect(findBotByWorkspace(readBots(), HOME)?.chatSessionId).toBe(OWNER_HOME_SESSION)
    } finally {
      leave()
    }
  })

  it('pins and locks the teammate Home chat in K while leaving the owner Home chat unlocked there', async () => {
    seedOwnerHomeInStore()
    const runtimeCall = vi.fn(async () => ({ ok: true, result: {} }))
    const { leave } = await enterTeammateViewWithChats(runtimeCall)
    try {
      const rawOwnerAgent = makeAgent()
      const tabsInView = useAppStore.getState().unifiedTabsByWorktree[VIEW] ?? []
      const ownerHomeInView = tabsInView.find((tab) => tab.entityId === OWNER_HOME_SESSION)!
      const mateSideInView = tabsInView.find((tab) => tab.entityId === MATE_SIDE_SESSION)!
      const mateHomeInView = tabsInView.find((tab) => tab.entityId === MATE_HOME_SESSION)!

      expect(isBotChatTab(mateHomeInView)).toBe(true)
      expect(isBotChatTab(ownerHomeInView)).toBe(false)
      expect(isBotChatTab(mateSideInView)).toBe(false)

      // Even direct shared helper calls with the raw catalog record resolve K to the teammate's Home.
      expect(workspaceHomeSessionId(rawOwnerAgent, VIEW)).toBe(MATE_HOME_SESSION)
      expect(isBotHomeTab(mateHomeInView, rawOwnerAgent)).toBe(true)
      expect(isBotHomeTab(ownerHomeInView, rawOwnerAgent)).toBe(false)
      expect(isHostedBotChatTab(mateHomeInView, rawOwnerAgent)).toBe(true)
      expect(isBotSideChatTab(mateSideInView, rawOwnerAgent)).toBe(true)
      expect(isBotSideChatTab(mateHomeInView, rawOwnerAgent)).toBe(false)

      // Pinned Home lookup and displayed tab order place teammate's Home first in K, never owner's Home.
      const lookup = homeBotLookupFor(readBots(), VIEW)
      expect(lookup).not.toBeNull()
      const rawOrder = [ownerHomeInView.id, mateSideInView.id, mateHomeInView.id]
      expect(displayedTabOrder(rawOrder, tabsInView, VIEW)).toEqual([
        mateHomeInView.id,
        ownerHomeInView.id,
        mateSideInView.id
      ])
      expect(
        findPinnedHomeTabId(
          [ownerHomeInView, mateSideInView, mateHomeInView].map(toTabBarItem),
          lookup
        )
      ).toBe(mateHomeInView.id)

      // Home close lock blocks Cmd+W / close command and chat pane close for teammate's Home, not owner's.
      expect(canCloseChatPane(1, mateHomeInView)).toBe(false)
      expect(canCloseChatPane(1, ownerHomeInView)).toBe(true)
      dispatchWorkspaceTabCommand({
        type: 'close',
        target: { kind: 'tab', worktreeId: VIEW, tabId: mateHomeInView.id }
      })
      expect(
        useAppStore.getState().unifiedTabsByWorktree[VIEW]?.some((t) => t.id === mateHomeInView.id)
      ).toBe(true)

      // Side chat pin rule refuses pinning a side chat in K.
      useAppStore.getState().pinTab(mateSideInView.id)
      expect(
        useAppStore.getState().unifiedTabsByWorktree[VIEW]?.find((t) => t.id === mateSideInView.id)
          ?.isPinned
      ).not.toBe(true)

      // Compatibility with view-environment executionHostId stamped on tabs when PR C lands.
      const viewHostId = toRuntimeExecutionHostId(teammateViewOwner(VIEW))
      const viewHostedHome = { ...mateHomeInView, executionHostId: viewHostId }
      expect(resolveWorkspaceAgent(readBots(), VIEW, viewHostId)?.homeSessionId).toBe(
        MATE_HOME_SESSION
      )
      expect(isBotChatTab(viewHostedHome)).toBe(true)
      expect(isHostedBotChatTab(viewHostedHome, rawOwnerAgent)).toBe(true)
    } finally {
      leave()
    }
  })

  it('keeps owner behavior outside K byte-identical across Home pin, New Home Chat, side chat, and open', async () => {
    seedOwnerHomeInStore()
    const ownerAgent = makeAgent()
    publishBots([ownerAgent])

    const calls: { method: string; params: unknown }[] = []
    const runtimeCall = vi.fn(async (request: { method: string; params?: unknown }) => {
      calls.push({ method: request.method, params: request.params })
      if (request.method === 'bots.chat.reset') {
        return { ok: true, result: { sessionId: 'owner-home-reset' } }
      }
      if (request.method === 'bots.session.start') {
        return { ok: true, result: { sessionId: 'owner-side-new' } }
      }
      if (request.method === 'bots.chat.open') {
        return { ok: true, result: { sessionId: OWNER_HOME_SESSION } }
      }
      if (request.method === 'bots.list') {
        return {
          ok: true,
          result: { bots: [ownerAgent], botsEnabled: true }
        }
      }
      if (request.method === 'agentSession.reveal') {
        const sessionId =
          typeof request.params === 'object' &&
          request.params !== null &&
          'sessionId' in request.params &&
          typeof request.params.sessionId === 'string'
            ? request.params.sessionId
            : ''
        return {
          ok: true,
          result: { ok: true, sessionId, workspaceId: HOME, agent: 'claude', readable: true }
        }
      }
      return { ok: true, result: {} }
    })
    vi.stubGlobal('api', {
      ...window.api,
      folderWorkspaces: {
        list: vi.fn(async () => [])
      },
      runtime: {
        ...window.api?.runtime,
        call: runtimeCall
      }
    })

    // Exact catalog object identity and Home pointer preserved outside K.
    const resolved = resolveWorkspaceAgent(readBots(), HOME)
    expect(resolved?.agent).toBe(ownerAgent)
    expect(resolved?.workspaceId).toBe(HOME)
    expect(resolved?.homeSessionId).toBe(OWNER_HOME_SESSION)
    expect(resolved?.teammateWorkspace).toBeNull()

    const ownerTabs = useAppStore.getState().unifiedTabsByWorktree[HOME]!
    const ownerHomeTab = ownerTabs.find((tab) => tab.entityId === OWNER_HOME_SESSION)!
    const ownerSideTab = ownerTabs.find((tab) => tab.entityId === OWNER_SIDE_SESSION)!
    expect(isBotChatTab(ownerHomeTab)).toBe(true)
    expect(isBotChatTab(ownerSideTab)).toBe(false)
    expect(displayedTabOrder([ownerSideTab.id, ownerHomeTab.id], ownerTabs, HOME)).toEqual([
      ownerHomeTab.id,
      ownerSideTab.id
    ])

    // New Home Chat and New agent side chat send exact local owner RPCs.
    const { result } = renderHook(() => useBotNewChatLaunch(ownerAgent, HOME), {
      wrapper: withConfirmProvider
    })
    await act(async () => {
      await result.current.newHomeChat()
    })
    expect(calls[0]).toEqual({ method: 'bots.chat.reset', params: { botId: AGENT_ID } })

    const beforeSideIndex = calls.length
    act(() => {
      result.current.startSideChat('codex')
    })
    await vi.waitFor(() =>
      expect(calls.slice(beforeSideIndex)).toContainEqual({
        method: 'bots.session.start',
        params: { agent: 'codex', botId: AGENT_ID }
      })
    )

    // Opening an existing owner side chat activates it in HOME and marks it seen locally.
    openBotSession(ownerAgent, OWNER_SIDE_SESSION, HOME)
    await vi.waitFor(() =>
      expect(useAppStore.getState().groupsByWorktree[HOME]?.[0]?.activeTabId).toBe(ownerSideTab.id)
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)

    // openWorkspaceHomeTab without teammate workspace still opens owner's Home chat locally.
    const beforeOpenIndex = calls.length
    await openWorkspaceHomeTab(ownerAgent)
    expect(calls.slice(beforeOpenIndex)).toContainEqual({
      method: 'bots.chat.open',
      params: { botId: AGENT_ID }
    })
  })

  it('loads old saved session data and legacy agent records without shares or executionHostId', () => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    // Legacy agent record saved before `shares` / `homeSessionId` existed.
    const legacyAgent = makeAgent({ shares: undefined })
    const legacyShareWithoutHome = makeAgent({
      id: 'agent-legacy-share',
      folderWorkspaceId: 'home-legacy',
      chatSessionId: 'owner-legacy-home',
      shares: [
        {
          kind: 'account',
          shareId: 'share-legacy',
          accountId: MATE_ACCOUNT_ID,
          name: 'Maya',
          email: 'maya@example.com',
          addedAt: 1
        }
      ]
    })
    publishBots([legacyAgent, legacyShareWithoutHome])

    // Old saved tab missing `executionHostId`.
    const oldSavedHomeTab: Tab = {
      id: `structured-agent-session-${OWNER_HOME_SESSION}`,
      entityId: OWNER_HOME_SESSION,
      groupId: 'g-old',
      worktreeId: HOME,
      contentType: 'agent-session',
      label: 'Home',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    const oldSavedSideTab: Tab = {
      ...oldSavedHomeTab,
      id: 'structured-agent-session-old-side',
      entityId: 'old-side',
      label: 'Old side'
    }

    expect(isBotHomeTab(oldSavedHomeTab, legacyAgent)).toBe(true)
    expect(isBotChatTab(oldSavedHomeTab)).toBe(true)
    expect(isBotChatTab(oldSavedSideTab)).toBe(false)
    expect(
      displayedTabOrder(
        [oldSavedSideTab.id, oldSavedHomeTab.id],
        [oldSavedSideTab, oldSavedHomeTab],
        HOME
      )
    ).toEqual([oldSavedHomeTab.id, oldSavedSideTab.id])

    // A legacy share without `homeSessionId` never falls back to the owner's `chatSessionId`.
    const legacyView = personWorkspaceKey({
      folderWorkspaceId: 'home-legacy',
      botId: 'agent-legacy-share',
      accountId: MATE_ACCOUNT_ID
    })
    const resolvedLegacyView = resolveWorkspaceAgent(readBots(), legacyView)
    expect(resolvedLegacyView?.homeSessionId).toBeNull()
    expect(
      isBotChatTab({
        contentType: 'agent-session',
        entityId: 'owner-legacy-home',
        worktreeId: legacyView
      })
    ).toBe(false)
  })
})
