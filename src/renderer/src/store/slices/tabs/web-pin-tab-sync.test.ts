// @vitest-environment happy-dom
// Regression guard: Orca Web pins/unpins Bot side chats and non-terminal tabs via session.tabs.setTabProps
// when server-layout-frames are disabled, and hides/refuses side-chat pins on v2-only hosts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BOTS_HOME_PIN_RUNTIME_CAPABILITY,
  BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY,
  BOTS_HOME_PIN_SIDE_CHATS_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botPinRule } from '@/lib/bot-host-capability'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useAppStore } from '@/store/index'
import { makeStructuredChatTab, makeTabGroup, makeUnifiedTab } from './tab-group.test-fixture'
import { sideChatPinRefusedByRule } from './bot-side-chat-pin-rule'

const setWebRuntimeTabPropsMock = vi.fn()
const mockBots: {
  id: string
  hostId: ReturnType<typeof toRuntimeExecutionHostId>
  chatSessionId: string
  folderWorkspaceId: string
  shares: {
    kind: 'account'
    shareId: string
    accountId: string
    email: string
    addedAt: number
    homeSessionId: string
  }[]
}[] = []

vi.mock('@/runtime/hosted-terminals/actions/web-runtime-tab-properties', () => ({
  setWebRuntimeTabProps: (...args: unknown[]) => setWebRuntimeTabPropsMock(...args)
}))
vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => mockBots
}))

const ENV_ID = 'env-1'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const BOT_FOLDER_ID = 'bot-folder-1'
const BOT_WORKTREE_ID = folderWorkspaceKey(BOT_FOLDER_ID)
const REGULAR_WORKTREE_ID = folderWorkspaceKey('ws-regular')
const TEAMMATE_WORKTREE_ID = personWorkspaceKey({
  botId: 'bot-1',
  folderWorkspaceId: BOT_FOLDER_ID,
  accountId: 'teammate-1'
})

function makeEnvironment(): PublicKnownRuntimeEnvironment {
  return {
    id: ENV_ID,
    name: 'Host',
    endpoints: [{ id: 'ep-1', kind: 'websocket', label: 'Host', endpoint: 'ws://127.0.0.1:6768' }],
    preferredEndpointId: 'ep-1',
    runtimeId: 'rt-1',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: 1,
    pairingRevision: 1
  }
}

function makeStatuses(
  capabilities: readonly RuntimeCapability[]
): Map<string, RuntimeEnvironmentStatus> {
  const status = {
    runtimeId: 'rt-1',
    rendererGraphEpoch: 1,
    graphStatus: 'ready' as const,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    capabilities: [...capabilities]
  }
  return new Map([
    [
      ENV_ID,
      {
        status,
        checkedAt: 1,
        snapshot: {
          environmentId: ENV_ID,
          pairingRevision: 1,
          sequence: 1,
          checkedAt: 1,
          status,
          verification: 'verified',
          transport: 'ready'
        }
      }
    ]
  ])
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

let previousWebClient: PropertyDescriptor | undefined

beforeEach(() => {
  previousWebClient = Object.getOwnPropertyDescriptor(window, '__ORCA_WEB_CLIENT__')
  Reflect.set(window, '__ORCA_WEB_CLIENT__', true)
  setWebRuntimeTabPropsMock.mockReset()
  mockBots.length = 0
  mockBots.push({
    id: 'bot-1',
    hostId: HOST_ID,
    chatSessionId: 'home-session',
    folderWorkspaceId: BOT_FOLDER_ID,
    shares: [
      {
        kind: 'account',
        shareId: 'share-1',
        accountId: 'teammate-1',
        email: 'teammate@example.com',
        addedAt: 1,
        homeSessionId: 'teammate-home'
      }
    ]
  })
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    runtimeEnvironments: [makeEnvironment()],
    folderWorkspaces: [
      makeFolderWorkspace({
        id: BOT_FOLDER_ID,
        name: 'Bot Workspace',
        folderPath: '/work/bot-workspace',
        executionHostId: HOST_ID
      }),
      makeFolderWorkspace({
        id: 'ws-regular',
        name: 'Regular Workspace',
        folderPath: '/work/regular-workspace',
        executionHostId: HOST_ID
      })
    ],
    settings: {
      ...getDefaultSettings('/work/home'),
      botsEnabled: true
    }
  })
})

afterEach(() => {
  if (previousWebClient) {
    Object.defineProperty(window, '__ORCA_WEB_CLIENT__', previousWebClient)
  } else {
    Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
  }
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function setVerifiedCapabilities(capabilities: readonly RuntimeCapability[]): void {
  useAppStore.setState({ runtimeStatusByEnvironmentId: makeStatuses(capabilities) })
}

describe('Orca Web tab pinning and host mirroring', () => {
  it('pins and unpins a Bot side chat in Orca Web when the host advertises bots.home-pin.v3', async () => {
    const caps: RuntimeCapability[] = [
      BOTS_HOME_PIN_RUNTIME_CAPABILITY,
      BOTS_HOME_PIN_SIDE_CHATS_RUNTIME_CAPABILITY,
      BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY
    ]
    setVerifiedCapabilities(caps)
    const homeTab = makeStructuredChatTab({
      id: 'tab-home',
      entityId: 'home-session',
      worktreeId: BOT_WORKTREE_ID,
      groupId: 'g1',
      executionHostId: HOST_ID,
      isPinned: true
    })
    const sideTab = makeStructuredChatTab({
      id: 'tab-side',
      entityId: 'side-session',
      worktreeId: BOT_WORKTREE_ID,
      groupId: 'g1',
      executionHostId: HOST_ID,
      isPinned: false
    })
    useAppStore.setState({
      unifiedTabsByWorktree: { [BOT_WORKTREE_ID]: [homeTab, sideTab] },
      groupsByWorktree: {
        [BOT_WORKTREE_ID]: [
          makeTabGroup({
            id: 'g1',
            worktreeId: BOT_WORKTREE_ID,
            tabOrder: ['tab-home', 'tab-side'],
            activeTabId: 'tab-side'
          })
        ]
      }
    })

    const rule = botPinRule(mockBots[0]!, makeStatuses(caps))
    expect(rule).toBe('home')
    expect(sideChatPinRefusedByRule(sideTab, rule)).toBe(false)

    // TabBar's withLayoutOwnerTabProps falls back with layoutOwnerHandled: true in web mode.
    useAppStore.getState().pinTab('tab-side', { layoutOwnerHandled: true })
    await flushMicrotasks()

    expect(
      useAppStore
        .getState()
        .unifiedTabsByWorktree[BOT_WORKTREE_ID]?.find((t) => t.id === 'tab-side')?.isPinned
    ).toBe(true)
    expect(useAppStore.getState().groupsByWorktree[BOT_WORKTREE_ID]?.[0]?.tabOrder).toEqual([
      'tab-home',
      'tab-side'
    ])
    expect(setWebRuntimeTabPropsMock).toHaveBeenCalledWith({
      worktreeId: BOT_WORKTREE_ID,
      tabId: 'tab-side',
      isPinned: true
    })

    setWebRuntimeTabPropsMock.mockClear()
    useAppStore.getState().unpinTab('tab-side', { layoutOwnerHandled: true })
    await flushMicrotasks()

    expect(
      useAppStore
        .getState()
        .unifiedTabsByWorktree[BOT_WORKTREE_ID]?.find((t) => t.id === 'tab-side')?.isPinned
    ).toBe(false)
    expect(setWebRuntimeTabPropsMock).toHaveBeenCalledWith({
      worktreeId: BOT_WORKTREE_ID,
      tabId: 'tab-side',
      isPinned: false
    })
  })

  it('treats v2-only hosts as home-only in Orca Web so Pin Tab is hidden and refused', async () => {
    const v2Only: RuntimeCapability[] = [
      BOTS_HOME_PIN_RUNTIME_CAPABILITY,
      BOTS_HOME_PIN_SIDE_CHATS_RUNTIME_CAPABILITY
    ]
    setVerifiedCapabilities(v2Only)
    const sideTab = makeStructuredChatTab({
      id: 'tab-side',
      entityId: 'side-session',
      worktreeId: BOT_WORKTREE_ID,
      groupId: 'g1',
      executionHostId: HOST_ID,
      isPinned: false
    })
    useAppStore.setState({
      unifiedTabsByWorktree: { [BOT_WORKTREE_ID]: [sideTab] },
      groupsByWorktree: {
        [BOT_WORKTREE_ID]: [
          makeTabGroup({ id: 'g1', worktreeId: BOT_WORKTREE_ID, tabOrder: ['tab-side'] })
        ]
      }
    })

    const rule = botPinRule(mockBots[0]!, makeStatuses(v2Only))
    expect(rule).toBe('home-only')
    expect(sideChatPinRefusedByRule(sideTab, rule)).toBe(true)

    useAppStore.getState().pinTab('tab-side', { layoutOwnerHandled: true })
    await flushMicrotasks()

    expect(useAppStore.getState().unifiedTabsByWorktree[BOT_WORKTREE_ID]?.[0]?.isPinned).toBe(false)
    expect(setWebRuntimeTabPropsMock).not.toHaveBeenCalled()
  })

  it('still refuses pinning a teammate person-workspace side chat even on a v3 host', async () => {
    const caps: RuntimeCapability[] = [
      BOTS_HOME_PIN_RUNTIME_CAPABILITY,
      BOTS_HOME_PIN_SIDE_CHATS_RUNTIME_CAPABILITY,
      BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY
    ]
    setVerifiedCapabilities(caps)
    const teammateSide = makeStructuredChatTab({
      id: 'tab-teammate-side',
      entityId: 'teammate-side',
      worktreeId: TEAMMATE_WORKTREE_ID,
      groupId: 'gt',
      executionHostId: HOST_ID,
      isPinned: false
    })
    useAppStore.setState({
      unifiedTabsByWorktree: { [TEAMMATE_WORKTREE_ID]: [teammateSide] },
      groupsByWorktree: {
        [TEAMMATE_WORKTREE_ID]: [
          makeTabGroup({
            id: 'gt',
            worktreeId: TEAMMATE_WORKTREE_ID,
            tabOrder: ['tab-teammate-side']
          })
        ]
      }
    })

    const rule = botPinRule(mockBots[0]!, makeStatuses(caps))
    expect(sideChatPinRefusedByRule(teammateSide, rule)).toBe(true)

    useAppStore.getState().pinTab('tab-teammate-side')
    await flushMicrotasks()

    expect(useAppStore.getState().unifiedTabsByWorktree[TEAMMATE_WORKTREE_ID]?.[0]?.isPinned).toBe(
      false
    )
    expect(setWebRuntimeTabPropsMock).not.toHaveBeenCalled()
  })

  it('mirrors pin and unpin to the host for terminal, chat, browser, editor, and diff tabs, but skips room tabs', async () => {
    const tabs = [
      makeUnifiedTab({
        id: 't-term',
        worktreeId: REGULAR_WORKTREE_ID,
        groupId: 'g1',
        contentType: 'terminal',
        executionHostId: HOST_ID
      }),
      makeStructuredChatTab({
        id: 't-chat',
        entityId: 'chat-1',
        worktreeId: REGULAR_WORKTREE_ID,
        groupId: 'g1',
        executionHostId: HOST_ID
      }),
      makeUnifiedTab({
        id: 't-browser',
        worktreeId: REGULAR_WORKTREE_ID,
        groupId: 'g1',
        contentType: 'browser',
        executionHostId: HOST_ID
      }),
      makeUnifiedTab({
        id: 't-editor',
        worktreeId: REGULAR_WORKTREE_ID,
        groupId: 'g1',
        contentType: 'editor',
        executionHostId: HOST_ID
      }),
      makeUnifiedTab({
        id: 't-diff',
        worktreeId: REGULAR_WORKTREE_ID,
        groupId: 'g1',
        contentType: 'diff',
        executionHostId: HOST_ID
      }),
      makeUnifiedTab({
        id: 't-room',
        worktreeId: REGULAR_WORKTREE_ID,
        groupId: 'g1',
        contentType: 'room',
        executionHostId: HOST_ID
      })
    ]
    useAppStore.setState({
      unifiedTabsByWorktree: { [REGULAR_WORKTREE_ID]: tabs },
      groupsByWorktree: {
        [REGULAR_WORKTREE_ID]: [
          makeTabGroup({
            id: 'g1',
            worktreeId: REGULAR_WORKTREE_ID,
            tabOrder: tabs.map((t) => t.id)
          })
        ]
      }
    })

    for (const tab of tabs) {
      useAppStore.getState().pinTab(tab.id)
    }
    await flushMicrotasks()

    expect(setWebRuntimeTabPropsMock.mock.calls).toEqual([
      [{ worktreeId: REGULAR_WORKTREE_ID, tabId: 't-term', isPinned: true }],
      [{ worktreeId: REGULAR_WORKTREE_ID, tabId: 't-chat', isPinned: true }],
      [{ worktreeId: REGULAR_WORKTREE_ID, tabId: 't-browser', isPinned: true }],
      [{ worktreeId: REGULAR_WORKTREE_ID, tabId: 't-editor', isPinned: true }],
      [{ worktreeId: REGULAR_WORKTREE_ID, tabId: 't-diff', isPinned: true }]
    ])

    setWebRuntimeTabPropsMock.mockClear()
    for (const tab of tabs) {
      useAppStore.getState().unpinTab(tab.id)
    }
    await flushMicrotasks()

    expect(setWebRuntimeTabPropsMock.mock.calls).toEqual([
      [{ worktreeId: REGULAR_WORKTREE_ID, tabId: 't-term', isPinned: false }],
      [{ worktreeId: REGULAR_WORKTREE_ID, tabId: 't-chat', isPinned: false }],
      [{ worktreeId: REGULAR_WORKTREE_ID, tabId: 't-browser', isPinned: false }],
      [{ worktreeId: REGULAR_WORKTREE_ID, tabId: 't-editor', isPinned: false }],
      [{ worktreeId: REGULAR_WORKTREE_ID, tabId: 't-diff', isPinned: false }]
    ])
  })
})
