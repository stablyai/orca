// @vitest-environment happy-dom

import type React from 'react'
import { act, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots, readBots } from '@/lib/bot-catalog-snapshot'
import * as resolveOwnerModule from '@/lib/workspace/ownership/resolve-owner'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { runtimeCompatibilityChecks } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { useTeammateViewMirror } from '@/runtime/teammate-view/teammate-view-mirror'
import { endTeammateView, viewTeammateWorkspace } from '@/runtime/teammate-view/teammate-view-owner'
import { teammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import TabBar from '../tab-bar/TabBar'
import { TabBarAgentPickerEntry } from '../tab-bar/create-entry/TabBarAgentPickerEntry'
import { findPinnedHomeTabId } from '../tab-bar/model/pinned-home-tab'
import type { TabBarItem } from '../tab-bar/model/tab-bar-item-model'
import type { NewTabAgentMenuModel } from '../agent/launch-menu/new-tab-agent-menu-model'
import { canCloseChatPane } from '../native-chat/pane/actions/use-structured-chat-pane-actions'
import BotChatsPanel from './BotChatsPanel'
import { BotHomeChat } from './BotHomeChat'
import { BotChatTreeGroup } from './BotChatTreeGroup'
import { displayedTabOrder, homeBotLookupFor } from './bot-home-tab-order'
import { openBotSession } from './bot-session-open'
import { findBotByWorkspace, isBotChatTab } from './bot-workspace'
import { useBotNewChatLaunch } from './use-bot-new-chat-launch'
import {
  newWorkspaceHomeChat,
  openWorkspaceHomeChat,
  openWorkspaceHomeChatRow,
  startWorkspaceAgentSession,
  TEAMMATE_WORKSPACE_ACTION_UNAVAILABLE
} from './workspace-agent-target'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { resolveWorkspaceAgent } from '../../../../shared/bots/workspace-agent-resolution'
import { STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../../shared/remote-runtime/protocol/protocol-version'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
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
const VIEW_ENV_ID = teammateViewOwner(VIEW)
const OWNER_HOME_SESSION = 'owner-home-session'
const MATE_HOME_SESSION = 'mate-home-session'
const MATE_SIDE_SESSION = 'mate-side-session'
const OWNER_SIDE_SESSION = 'owner-side-session'

const EMPTY_PICKER_INVENTORY: [] = []

const SETTLED_AGENT_MENU: NewTabAgentMenuModel = {
  state: 'settled',
  rows: [
    { kind: 'chat', agent: 'claude' },
    { kind: 'chat', agent: 'codex' }
  ],
  detection: {
    detectedIds: ['claude', 'codex'],
    isLoading: false,
    detectionFailed: false,
    isRefreshing: false,
    needsServerUpdate: false,
    refresh: async () => ['claude', 'codex']
  },
  terminalPending: false
}

const VIEW_ENV_STATUS = {
  runtimeId: 'rt-view-1',
  rendererGraphEpoch: 'epoch-1',
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 1,
  liveLeafCount: 1,
  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
  minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  capabilities: [STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY],
  appVersion: '1.0.0',
  protocolVersion: RUNTIME_PROTOCOL_VERSION,
  minCompatibleMobileVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
}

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

function withProviders({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <TooltipProvider>
      <ConfirmationDialogProvider>{children}</ConfirmationDialogProvider>
    </TooltipProvider>
  )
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
  runtimeCall: ReturnType<typeof vi.fn>,
  envCall?: ReturnType<typeof vi.fn>,
  options: { empty?: boolean } = {}
): Promise<{ leave: () => void }> {
  let push: ((response: unknown) => void) | null = null
  setLocalRuntimeCapabilitiesForTests([SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY])
  vi.stubGlobal('api', {
    ...window.api,
    ui: {
      ...window.api?.ui,
      setShortcutRecorderFocused: vi.fn()
    },
    folderWorkspaces: {
      list: vi.fn(async () => [])
    },
    runtime: {
      ...window.api?.runtime,
      call: runtimeCall,
      subscribe: vi.fn(async (_request: unknown, onResponse: (response: unknown) => void) => {
        push = onResponse
        return { unsubscribe: vi.fn() }
      })
    },
    ...(envCall
      ? {
          runtimeEnvironments: {
            ...window.api?.runtimeEnvironments,
            call: envCall
          }
        }
      : {})
  })
  const agent = makeAgent()
  publishBots([agent])
  const { unmount } = renderHook(() => useTeammateViewMirror())
  act(() => viewTeammateWorkspace(agent, MATE_ACCOUNT_ID, 'people-row'))
  await vi.waitFor(() => expect(push).not.toBeNull())
  const snapshotTab = (
    sessionId: string,
    title: string,
    isActive: boolean,
    isPinned?: boolean
  ) => ({
    type: 'agent-session',
    id: `agent-session:${sessionId}`,
    sessionId,
    title,
    agent: 'claude',
    isActive,
    ...(isPinned ? { isPinned: true } : {})
  })
  const snapshot = options.empty
    ? {
        type: 'snapshot',
        worktree: HOME,
        publicationEpoch: 'renderer:epoch-1',
        snapshotVersion: 1,
        activeGroupId: null,
        activeTabId: null,
        activeTabType: null,
        tabGroups: [],
        tabs: []
      }
    : {
        // Raw frame puts owner's Home and a side chat BEFORE the teammate's Home to prove pinning/order.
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
          snapshotTab(OWNER_HOME_SESSION, "Owner's Home", true),
          snapshotTab(MATE_SIDE_SESSION, 'Side chat', false),
          snapshotTab(MATE_HOME_SESSION, 'Home', false, true)
        ]
      }
  act(() => push?.({ ok: true, result: snapshot }))
  expect(useAppStore.getState().activeWorktreeId).toBe(VIEW)
  return {
    leave: () => {
      act(() => endTeammateView(HOME, 'back'))
      unmount()
    }
  }
}

function stubViewEnvironmentOwner(): void {
  const originalResolveOwner = resolveOwnerModule.resolveOwner
  vi.spyOn(resolveOwnerModule, 'resolveOwner').mockImplementation((state, ref) =>
    ref.workspaceId === VIEW
      ? {
          kind: 'resolved',
          owner: {
            endpoint: { kind: 'environment', environmentId: VIEW_ENV_ID },
            at: 'local'
          }
        }
      : originalResolveOwner(state, ref)
  )
}

function requestMethodOf(request: unknown): string {
  return typeof request === 'object' &&
    request !== null &&
    'method' in request &&
    typeof request.method === 'string'
    ? request.method
    : ''
}

afterEach(() => {
  runtimeCompatibilityChecks.clear()
  publishBots([])
  useAppStore.setState(useAppStore.getInitialState(), true)
  setLocalRuntimeCapabilitiesForTests([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('workspace-scoped agent resolution', () => {
  it('never auto-opens owner Home when mounting BotHomeChat in an empty teammate workspace', async () => {
    seedOwnerHomeInStore()
    const runtimeCall = vi.fn(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'bots.list') {
        return { ok: true, result: { bots: [makeAgent()], botsEnabled: true } }
      }
      if (request.method === 'bots.groups.list') {
        return { ok: true, result: { groups: [] } }
      }
      return { ok: true, result: { sessionId: 'unexpected-open' } }
    })
    const { leave } = await enterTeammateViewWithChats(runtimeCall, undefined, { empty: true })
    try {
      expect(useAppStore.getState().unifiedTabsByWorktree[VIEW] ?? []).toEqual([])
      const mounted = render(<BotHomeChat workspaceId={VIEW} />)
      await act(async () => {
        await Promise.resolve()
      })
      mounted.unmount()

      const chatOpenCalls = runtimeCall.mock.calls
        .map(([request]) => requestMethodOf(request))
        .filter((method) => method === 'bots.chat.open')
      expect(chatOpenCalls).toEqual([])
    } finally {
      leave()
    }
  })

  it('fails closed without touching owner Home when acting in K before a view environment exists', async () => {
    seedOwnerHomeInStore()
    const runtimeCall = vi.fn(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'bots.list') {
        return { ok: true, result: { bots: [makeAgent()], botsEnabled: true } }
      }
      if (request.method === 'bots.groups.list') {
        return { ok: true, result: { groups: [] } }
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

      await expect(newWorkspaceHomeChat(agentInView, VIEW)).rejects.toThrow(
        TEAMMATE_WORKSPACE_ACTION_UNAVAILABLE
      )
      await expect(
        startWorkspaceAgentSession(agentInView, { agent: 'codex' }, VIEW)
      ).rejects.toThrow(TEAMMATE_WORKSPACE_ACTION_UNAVAILABLE)
      await expect(openWorkspaceHomeChat(agentInView, VIEW)).rejects.toThrow(
        TEAMMATE_WORKSPACE_ACTION_UNAVAILABLE
      )
      expect(await openWorkspaceHomeChatRow(agentInView, MATE_HOME_SESSION, VIEW)).toBe(false)

      const { result } = renderHook(() => useBotNewChatLaunch(agentInView, VIEW), {
        wrapper: withProviders
      })
      await act(async () => {
        await result.current.newHomeChat()
        result.current.startSideChat('codex')
        await Promise.resolve()
      })

      const sideRow = makeChatTreeRow({ chatId: MATE_SIDE_SESSION, title: 'Maya side chat' })
      const mateHomeRow = makeChatTreeRow({
        chatId: MATE_HOME_SESSION,
        title: 'Maya Home',
        origin: 'home'
      })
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
        </TooltipProvider>
      )
      fireEvent.click(panel.getByRole('button', { name: /Maya side chat/i }))
      fireEvent.click(panel.getByRole('button', { name: /Maya Home/i }))
      panel.unmount()

      const actionCalls = runtimeCall.mock.calls
        .map(([request]) => requestMethodOf(request))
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

  it('routes TabBar, search picker, and Chats panel actions through the view environment when resolveOwner returns one', async () => {
    seedOwnerHomeInStore()
    stubViewEnvironmentOwner()
    const envCalls: { selector: string; method: string; params: unknown }[] = []
    const localCalls: { method: string; params: unknown }[] = []
    const runtimeCall = vi.fn(async (request: { method: string; params?: unknown }) => {
      localCalls.push({ method: request.method, params: request.params })
      if (request.method === 'bots.list') {
        return { ok: true, result: { bots: [makeAgent()], botsEnabled: true } }
      }
      if (request.method === 'bots.groups.list') {
        return { ok: true, result: { groups: [] } }
      }
      if (request.method === 'bots.chatTree') {
        return {
          ok: true,
          result: {
            chats: [
              makeChatTreeRow({ chatId: MATE_HOME_SESSION, title: 'Maya Home', origin: 'home' }),
              makeChatTreeRow({ chatId: OWNER_HOME_SESSION, title: 'Owner Home', origin: 'home' }),
              makeChatTreeRow({ chatId: 'mate-unopened-side', title: 'Unopened side chat' })
            ],
            workspaceChats: {}
          }
        }
      }
      if (request.method === 'bots.usageLimitStops') {
        return { ok: true, result: { stops: [] } }
      }
      return { ok: true, result: {} }
    })
    const envCall = vi.fn(
      async (request: { selector: string; method: string; params?: unknown }) => {
        envCalls.push({
          selector: request.selector,
          method: request.method,
          params: request.params
        })
        if (request.method === 'status.get') {
          return { ok: true, result: VIEW_ENV_STATUS }
        }
        if (request.method === 'session.tabs.list') {
          return { ok: true, result: { tabs: [], tabGroups: [] } }
        }
        if (request.method === 'orchestration.partyLocation') {
          const address =
            typeof request.params === 'object' &&
            request.params !== null &&
            'address' in request.params &&
            typeof request.params.address === 'string'
              ? request.params.address
              : ''
          const sessionId = address.replace(/^orca_session_id:/, '')
          return {
            ok: true,
            result: { location: { kind: 'chat', sessionId, worktreeId: VIEW } }
          }
        }
        if (request.method === 'bots.chat.reset') {
          return { ok: true, result: { sessionId: 'mate-home-reset' } }
        }
        if (request.method === 'bots.session.start') {
          return { ok: true, result: { sessionId: 'mate-side-created' } }
        }
        if (request.method === 'bots.chat.open') {
          return { ok: true, result: { sessionId: MATE_HOME_SESSION } }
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
            result: { ok: true, sessionId, workspaceId: VIEW, agent: 'claude', readable: true }
          }
        }
        return { ok: true, result: {} }
      }
    )

    const { leave } = await enterTeammateViewWithChats(runtimeCall, envCall)
    try {
      const ownerTabsBefore = structuredClone(useAppStore.getState().unifiedTabsByWorktree[HOME])
      const agentInView = findBotByWorkspace(readBots(), VIEW)!
      const tabsInView = (useAppStore.getState().unifiedTabsByWorktree[VIEW] ?? []).map((tab) => ({
        ...tab,
        contentType: 'agent-session' as const
      }))

      // 1. Real TabBar rendered for K: subscribes to catalog, pins Maya's Home, and routes + menu New Home Chat to view env.
      const bar = render(
        <TooltipProvider>
          <ConfirmationDialogProvider>
            <TabBar
              tabs={[]}
              agentSessionTabs={tabsInView}
              activeTabId={tabsInView[0]?.id ?? null}
              groupId="g-mate"
              worktreeId={VIEW}
              expandedPaneByTabId={{}}
              onActivate={() => {}}
              onClose={() => {}}
              onCloseOthers={() => {}}
              onCloseToRight={() => {}}
              onCloseToLeft={() => {}}
              onNewTerminalTab={() => {}}
              onNewBrowserTab={() => {}}
              onSetCustomTitle={() => {}}
              onSetTabColor={() => {}}
              onTogglePaneExpand={() => {}}
              tabBarOrder={tabsInView.map((tab) => tab.id)}
            />
          </ConfirmationDialogProvider>
        </TooltipProvider>
      )
      // Teammate's Home tab is rendered in the pinned slot first (requires TabBar's workspace-aware catalog subscription).
      const pinnedSlot = bar.container.querySelector('[data-pinned-home-slot]')
      expect(
        pinnedSlot?.querySelector('[data-tab-id="structured-agent-session-mate-home-session"]')
      ).not.toBeNull()
      expect(pinnedSlot?.querySelector('[data-bot-home]')).not.toBeNull()

      // Open TabBar's + menu and click "New Home Chat" -> reaches view environment, never owner's local host.
      fireEvent.pointerDown(bar.getByRole('button', { name: 'New tab' }))
      fireEvent.click(await bar.findByText('New Home Chat'))
      await vi.waitFor(() =>
        expect(envCalls).toContainEqual({
          selector: VIEW_ENV_ID,
          method: 'bots.chat.reset',
          params: { botId: AGENT_ID }
        })
      )
      bar.unmount()

      // 2. Real TabBarAgentPickerEntry rendered for K: search-launched Home & side chats route to the view environment.
      const envCountBeforePicker = envCalls.length
      const picker = render(
        <TooltipProvider>
          <ConfirmationDialogProvider>
            <TabBarAgentPickerEntry
              inventory={{
                subscribe: () => () => {},
                getSnapshot: () => EMPTY_PICKER_INVENTORY
              }}
              terminalPending={false}
              worktreeId={VIEW}
              groupId="g-mate"
              excludedTabId={null}
              menuOpen
              menuOptions={[]}
              botHome={{ bot: agentInView, agentMenu: SETTLED_AGENT_MENU }}
              onOpenDefaultTerminal={() => {}}
              onOpenEntry={async () => {}}
              onSelectMenuOption={() => {}}
            />
          </ConfirmationDialogProvider>
        </TooltipProvider>
      )
      fireEvent.change(picker.getByRole('combobox'), { target: { value: 'New Home Chat' } })
      fireEvent.click(await picker.findByRole('option', { name: /New Home Chat.*starts fresh/i }))
      await vi.waitFor(() =>
        expect(envCalls.slice(envCountBeforePicker)).toContainEqual({
          selector: VIEW_ENV_ID,
          method: 'bots.chat.reset',
          params: { botId: AGENT_ID }
        })
      )
      const envCountBeforeSidePicker = envCalls.length
      fireEvent.change(picker.getByRole('combobox'), { target: { value: 'Codex' } })
      fireEvent.click(await picker.findByRole('option', { name: /New Codex Chat/i }))
      await vi.waitFor(() =>
        expect(envCalls.slice(envCountBeforeSidePicker)).toContainEqual({
          selector: VIEW_ENV_ID,
          method: 'bots.session.start',
          params: { agent: 'codex', botId: AGENT_ID }
        })
      )
      picker.unmount()

      // 3. Real BotChatsPanel rendered while viewing K: clicking rows routes through view environment and stays in K.
      const chatsPanel = render(
        <TooltipProvider>
          <BotChatsPanel />
        </TooltipProvider>
      )
      const unopenedButton = await chatsPanel.findByRole('button', { name: /Unopened side chat/i })
      const envCountBeforePanel = envCalls.length
      fireEvent.click(unopenedButton)
      await vi.waitFor(() =>
        expect(envCalls.slice(envCountBeforePanel)).toContainEqual({
          selector: VIEW_ENV_ID,
          method: 'agentSession.reveal',
          params: { sessionId: 'mate-unopened-side' }
        })
      )

      const envCountBeforeHomeRow = envCalls.length
      fireEvent.click(chatsPanel.getByRole('button', { name: /Maya Home/i }))
      await vi.waitFor(() =>
        expect(envCalls.slice(envCountBeforeHomeRow)).toContainEqual({
          selector: VIEW_ENV_ID,
          method: 'bots.chat.open',
          params: { botId: AGENT_ID }
        })
      )
      chatsPanel.unmount()

      // Zero write/chat RPCs hit the local owner host, and owner's Home remained completely untouched.
      const localWriteMethods = localCalls
        .map((call) => call.method)
        .filter(
          (method) =>
            method === 'bots.chat.reset' ||
            method === 'bots.session.start' ||
            method === 'bots.chat.open' ||
            method === 'bots.chats.seen' ||
            method === 'agentSession.reveal'
        )
      expect(localWriteMethods).toEqual([])
      expect(useAppStore.getState().activeWorktreeId).toBe(VIEW)
      expect(useAppStore.getState().unifiedTabsByWorktree[HOME]).toEqual(ownerTabsBefore)
    } finally {
      leave()
    }
  })

  it('pins and locks the teammate Home chat in K while leaving the owner Home chat unlocked there', async () => {
    seedOwnerHomeInStore()
    const runtimeCall = vi.fn(async () => ({ ok: true, result: {} }))
    const { leave } = await enterTeammateViewWithChats(runtimeCall)
    try {
      const tabsInView = useAppStore.getState().unifiedTabsByWorktree[VIEW] ?? []
      const ownerHomeInView = tabsInView.find((tab) => tab.entityId === OWNER_HOME_SESSION)!
      const mateSideInView = tabsInView.find((tab) => tab.entityId === MATE_SIDE_SESSION)!
      const mateHomeInView = tabsInView.find((tab) => tab.entityId === MATE_HOME_SESSION)!

      expect(isBotChatTab(mateHomeInView)).toBe(true)
      expect(isBotChatTab(ownerHomeInView)).toBe(false)
      expect(isBotChatTab(mateSideInView)).toBe(false)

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

      // Tabs stamped with the view environment host still match isBotChatTab in K.
      const viewHostId = toRuntimeExecutionHostId(VIEW_ENV_ID)
      expect(isBotChatTab({ ...mateHomeInView, executionHostId: viewHostId })).toBe(true)
    } finally {
      leave()
    }
  })

  it('keeps owner behavior outside K byte-identical across Home pin, New Home Chat, side chat, open, and legacy tabs', async () => {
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
        return { ok: true, result: { bots: [ownerAgent], botsEnabled: true } }
      }
      return { ok: true, result: {} }
    })
    vi.stubGlobal('api', {
      ...window.api,
      folderWorkspaces: { list: vi.fn(async () => []) },
      runtime: { ...window.api?.runtime, call: runtimeCall }
    })

    // Exact catalog object identity and Home pointer preserved outside K.
    const resolved = resolveWorkspaceAgent(readBots(), HOME)
    expect(resolved?.agent).toBe(ownerAgent)
    expect(resolved?.homeSessionId).toBe(OWNER_HOME_SESSION)
    expect(resolved?.isOwnWorkspace).toBe(true)

    const ownerTabs = useAppStore.getState().unifiedTabsByWorktree[HOME]!
    const ownerHomeTab = ownerTabs.find((tab) => tab.entityId === OWNER_HOME_SESSION)!
    const ownerSideTab = ownerTabs.find((tab) => tab.entityId === OWNER_SIDE_SESSION)!
    expect(isBotChatTab(ownerHomeTab)).toBe(true)
    expect(isBotChatTab(ownerSideTab)).toBe(false)
    expect(displayedTabOrder([ownerSideTab.id, ownerHomeTab.id], ownerTabs, HOME)).toEqual([
      ownerHomeTab.id,
      ownerSideTab.id
    ])

    // Old saved tab missing `executionHostId` still resolves as Home in renderer helpers.
    const oldSavedHomeTab: Tab = { ...ownerHomeTab, executionHostId: undefined }
    expect(isBotChatTab(oldSavedHomeTab)).toBe(true)
    expect(
      displayedTabOrder(
        [ownerSideTab.id, oldSavedHomeTab.id],
        [ownerSideTab, oldSavedHomeTab],
        HOME
      )
    ).toEqual([oldSavedHomeTab.id, ownerSideTab.id])

    const { result } = renderHook(() => useBotNewChatLaunch(ownerAgent, HOME), {
      wrapper: withProviders
    })
    const beforeResetIndex = calls.length
    await act(async () => {
      await result.current.newHomeChat()
    })
    expect(calls.slice(beforeResetIndex)).toContainEqual({
      method: 'bots.chat.reset',
      params: { botId: AGENT_ID }
    })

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

    openBotSession(ownerAgent, OWNER_SIDE_SESSION, HOME)
    await vi.waitFor(() =>
      expect(useAppStore.getState().groupsByWorktree[HOME]?.[0]?.activeTabId).toBe(ownerSideTab.id)
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)

    const beforeOpenIndex = calls.length
    await openWorkspaceHomeChatRow(ownerAgent, OWNER_HOME_SESSION, HOME)
    expect(calls.slice(beforeOpenIndex)).toContainEqual({
      method: 'bots.chat.open',
      params: { botId: AGENT_ID }
    })
  })
})
