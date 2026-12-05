// @vitest-environment happy-dom
// Renderer invariants for B4: cross-window bot open payload forwarding (draft/itemId/place/entryKey),
// re-route guard on boot before ownership snapshot lands, and silent return to main for bots.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../shared/bot-types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type BotWindowClaim,
  type WindowWorkspaceRef
} from '../../../../shared/window-ownership/window-claims'
import type { OwnershipMovedNotice } from '../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { openBotHomeTab } from '@/lib/bot-home-open'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { openBotConnectorsTab, openBotSettings } from '@/components/bots/bot-settings-open'
import {
  hasPendingBotItemOpenRequest,
  openBotItemNumber
} from '@/components/bots/items/bot-item-open'
import {
  readBotSettingsPlace,
  setBotSettingsPlace
} from '@/components/bots/settings-view/bot-settings-place'
import { openBotConnectorPage } from '@/components/bots/bot-connector-page'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/components/native-chat/drafts/native-chat-draft-views'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { registerNativeChatComposerReclaim } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import {
  targetBotLinkItem,
  useBotLinkItemTarget
} from '@/lib/agent-session/open/bot-link-item-target'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useAppStore } from '@/store/index'

const mocks = vi.hoisted(() => ({
  activateAiVaultStructuredSession: vi.fn(async () => true),
  callRuntimeRpc: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({
    item: { uid: 'item-uid-12', owner: { botId: 'layout-owner' } }
  })),
  toast: Object.assign(
    vi.fn(() => 'toast-id'),
    {
      dismiss: vi.fn(),
      error: vi.fn(),
      info: vi.fn()
    }
  )
}))

vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: mocks.callRuntimeRpc
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: mocks.activateAiVaultStructuredSession
}))

import { applyBotOpenRequest, installBotOpenRoutingListener } from './bot-open-routing-listener'
import { registerWindowOwnershipMovedToast } from './window-ownership-moved-toast'

const BOT_HOME_ID = 'fw-layout-owner'
const BOT_HOME_KEY = folderWorkspaceKey(BOT_HOME_ID)
const BOT_HOME_IDENTITY = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, BOT_HOME_KEY)
const CHAT_SESSION_ID = 'chat-layout-owner'

const bot: Bot = {
  id: 'layout-owner',
  name: 'Layout owner',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'layout-owner',
  folderWorkspaceId: BOT_HOME_ID,
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: CHAT_SESSION_ID,
  createdAt: 1,
  updatedAt: 1
}

function installOwnershipBridge(options: {
  windowKey: string
  windowKind: 'main' | 'bot'
  onMovedListeners?: ((notice: OwnershipMovedNotice) => void)[]
  onMoveRemoteFolderListeners?: ((ref: WindowWorkspaceRef) => void)[]
}) {
  const openBot = vi.fn(async () => ({ ok: true }))
  const select = vi.fn(async () => ({ ok: true }))
  const prevApi = window.api
  const ownership = {
    windowKey: options.windowKey,
    windowKind: options.windowKind,
    get: async () => ({ claims: [], ownerByWorkspace: {} }),
    onChanged: () => () => {},
    onMoved: (cb: (notice: OwnershipMovedNotice) => void) => {
      options.onMovedListeners?.push(cb)
      return () => {}
    },
    onMoveFailed: () => () => {},
    onMoveRemoteFolderToNewWindow: (cb: (ref: WindowWorkspaceRef) => void) => {
      options.onMoveRemoteFolderListeners?.push(cb)
      return () => {}
    },
    onCreatedElsewhere: () => () => {},
    select,
    openBot,
    onBotOpen: () => () => {},
    consumePendingBotOpen: async () => null,
    launchAgent: async () => ({ ok: true }),
    onLaunchAgent: () => () => {},
    replyLaunchAgentResult: () => {},
    reopenLastClosed: async () => null,
    onRelease: () => () => {},
    onReleaseAborted: () => () => {},
    replyReleased: () => {}
  }
  const runtime = {
    ...prevApi?.runtime,
    call: vi.fn(async () => ({ ok: true, result: { ok: true } }))
  }
  Object.defineProperty(window, 'api', {
    value: { ...prevApi, ownership, runtime },
    configurable: true,
    writable: true
  })
  return { openBot, select }
}

describe('B4 cross-window bot open routing and silent bot return', () => {
  const prevFolderWorkspaces = useAppStore.getState().folderWorkspaces
  const prevActiveView = useAppStore.getState().activeView
  const prevRightTab = useAppStore.getState().rightSidebarTab

  beforeEach(() => {
    mocks.activateAiVaultStructuredSession.mockClear()
    mocks.callRuntimeRpc.mockReset()
    mocks.callRuntimeRpc.mockResolvedValue({
      item: { uid: 'item-uid-12', owner: { botId: 'layout-owner' } }
    })
    mocks.toast.mockClear()
    mocks.toast.dismiss.mockClear()
    mocks.toast.error.mockClear()
    mocks.toast.info.mockClear()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    publishBots([bot], { threadReplies: false, webhooks: false })
    writeNativeChatDraftCache(structuredAgentSessionDraftScopeKey(CHAT_SESSION_ID), '')
    targetBotLinkItem(CHAT_SESSION_ID, undefined)
    setBotSettingsPlace('panel', null)
    openBotConnectorPage(null)
    useAppStore.setState({
      activeView: 'terminal',
      folderWorkspaces: [
        makeFolderWorkspace({
          id: BOT_HOME_ID,
          name: bot.name,
          folderPath: '/bots/layout-owner'
        })
      ]
    })
  })

  afterEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    writeNativeChatDraftCache(structuredAgentSessionDraftScopeKey(CHAT_SESSION_ID), '')
    targetBotLinkItem(CHAT_SESSION_ID, undefined)
    setBotSettingsPlace('panel', null)
    openBotConnectorPage(null)
    useAppStore.setState({
      activeView: prevActiveView,
      rightSidebarTab: prevRightTab,
      folderWorkspaces: prevFolderWorkspaces
    })
    vi.restoreAllMocks()
  })

  it('forwards draft, settings place, and connectors entryKey to the owning window without mutating main', async () => {
    const { openBot } = installOwnershipBridge({ windowKey: MAIN_WINDOW_KEY, windowKind: 'main' })
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'win-bot-2',
          windowNumber: 2,
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              homeWorkspaceKey: BOT_HOME_KEY,
              botId: bot.id
            }
          ]
        }
      ],
      ownerByWorkspace: { [BOT_HOME_IDENTITY]: 'win-bot-2' }
    })

    const draftText = 'Set up webhook events for this automation'
    expect(await openBotHomeTab(bot, { draft: draftText })).toBe(true)
    expect(openBot).toHaveBeenLastCalledWith({
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: BOT_HOME_KEY,
      botId: bot.id,
      target: { kind: 'chat', sessionId: CHAT_SESSION_ID, draft: draftText }
    })
    // Main's local draft cache must stay untouched when the bot is popped out.
    expect(readNativeChatDraftCache(structuredAgentSessionDraftScopeKey(CHAT_SESSION_ID))).toBe('')

    openBotSettings(bot.id, 'memory-history')
    expect(openBot).toHaveBeenLastCalledWith({
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: BOT_HOME_KEY,
      botId: bot.id,
      target: { kind: 'settings', place: 'memory-history' }
    })
    expect(readBotSettingsPlace('panel')).toBeNull()

    expect(openBotConnectorsTab(bot, 'slack')).toBe(true)
    expect(openBot).toHaveBeenLastCalledWith({
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: BOT_HOME_KEY,
      botId: bot.id,
      target: { kind: 'connectors', entryKey: 'slack' }
    })

    // Opening item:<n> for a popped-out bot forwards itemNumber with zero host RPC in main.
    expect(await openBotItemNumber({ bot, group: false }, 12, () => true)).toBe('opened')
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
    expect(openBot).toHaveBeenLastCalledWith({
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: BOT_HOME_KEY,
      botId: bot.id,
      target: { kind: 'itemNumber', number: 12 }
    })
  })

  it('applies chat draft, itemId, settings place, and connectors entryKey in the owner without bouncing during boot', async () => {
    // Secondary bot window at boot before ownership snapshot arrives: empty snapshot reads as main-owned.
    const { openBot, select } = installOwnershipBridge({
      windowKey: 'win-bot-2',
      windowKind: 'bot'
    })
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })

    const focusSpy = vi.fn()
    const unregisterComposer = registerNativeChatComposerReclaim(
      structuredAgentSessionTabId(CHAT_SESSION_ID),
      focusSpy,
      null
    )
    try {
      await applyBotOpenRequest({
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: BOT_HOME_KEY,
        botId: bot.id,
        target: {
          kind: 'chat',
          sessionId: CHAT_SESSION_ID,
          draft: 'Wire up Linear webhook',
          itemId: 'item-42'
        }
      })
      expect(mocks.activateAiVaultStructuredSession).toHaveBeenCalledWith(
        {
          structuredSession: {
            sessionId: CHAT_SESSION_ID,
            workspaceId: BOT_HOME_KEY
          }
        },
        expect.objectContaining({ retry: expect.any(Function) }),
        { kind: 'local' }
      )
      expect(readNativeChatDraftCache(structuredAgentSessionDraftScopeKey(CHAT_SESSION_ID))).toBe(
        'Wire up Linear webhook'
      )
      expect(useBotLinkItemTarget.getState().target).toEqual({
        sessionId: CHAT_SESSION_ID,
        itemId: 'item-42'
      })
      expect(focusSpy).toHaveBeenCalled()

      await applyBotOpenRequest({
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: BOT_HOME_KEY,
        botId: bot.id,
        target: { kind: 'settings', place: 'memory-history' }
      })
      expect(readBotSettingsPlace('panel')).toEqual({
        botId: bot.id,
        page: 'memory',
        memoryTab: 'history'
      })

      await applyBotOpenRequest({
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: BOT_HOME_KEY,
        botId: bot.id,
        target: { kind: 'connectors', entryKey: 'slack' }
      })
      expect(useAppStore.getState().rightSidebarTab).toBe('bot-connectors')

      await applyBotOpenRequest({
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: BOT_HOME_KEY,
        botId: bot.id,
        target: { kind: 'itemNumber', number: 12 }
      })
      expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(1)
      expect(hasPendingBotItemOpenRequest(bot)).toBe(true)
      expect(useAppStore.getState().rightSidebarTab).toBe('bot-activity')

      // Re-route guard prevented every owner-routed apply from bouncing back to main.
      expect(openBot).not.toHaveBeenCalled()
      expect(select).not.toHaveBeenCalled()
    } finally {
      unregisterComposer()
    }
  })

  it('suppresses the moved-back toast and Reopen action when a bot returns to main', () => {
    const movedListeners: ((notice: OwnershipMovedNotice) => void)[] = []
    installOwnershipBridge({
      windowKey: MAIN_WINDOW_KEY,
      windowKind: 'main',
      onMovedListeners: movedListeners
    })
    const unsubs: (() => void)[] = []
    registerWindowOwnershipMovedToast(unsubs)

    const botClaim: BotWindowClaim = {
      kind: 'bot',
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: BOT_HOME_KEY,
      botId: bot.id
    }
    try {
      for (const reason of ['release', 'window-closed'] as const) {
        for (const listener of movedListeners) {
          listener({
            fromWindowKey: 'win-bot-2',
            toWindowKey: MAIN_WINDOW_KEY,
            workspaces: [BOT_HOME_IDENTITY],
            reason,
            closedItem: botClaim
          })
        }
      }
      expect(mocks.toast).not.toHaveBeenCalled()

      // Non-bot workspace return still triggers the moved-back toast, proving the listener is active.
      for (const listener of movedListeners) {
        listener({
          fromWindowKey: 'win-ws-3',
          toWindowKey: MAIN_WINDOW_KEY,
          workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/ws-1')],
          reason: 'window-closed',
          closedItem: {
            kind: 'workspace',
            hostId: LOCAL_EXECUTION_HOST_ID,
            workspaceKey: 'repo::/ws-1'
          }
        })
      }
      expect(mocks.toast).toHaveBeenCalledTimes(1)
    } finally {
      unsubs.forEach((u) => u())
    }
  })

  it('reports remote-folder bot and folder pop-out refusals and errors via toast', async () => {
    const remoteHostId = toRuntimeExecutionHostId('env-remote-1')
    const remoteHomeId = 'fw-remote-bot'
    const remoteHomeKey = folderWorkspaceKey(remoteHomeId)
    const remoteBot: Bot = stampBotHost(remoteHostId, {
      ...bot,
      id: 'remote-bot',
      name: 'Remote bot',
      folderWorkspaceId: remoteHomeId
    })
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: remoteHostId, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([remoteBot], { threadReplies: false, webhooks: false }, remoteHostId)

    const moveRemoteListeners: ((ref: WindowWorkspaceRef) => void)[] = []
    installOwnershipBridge({
      windowKey: MAIN_WINDOW_KEY,
      windowKind: 'main',
      onMoveRemoteFolderListeners: moveRemoteListeners
    })
    const unsubs: (() => void)[] = []
    installBotOpenRoutingListener(unsubs)

    try {
      // Bot claim refusal shows the bot refusal toast.
      mocks.callRuntimeRpc.mockResolvedValueOnce({ ok: false, code: 'busy' })
      moveRemoteListeners.forEach((listener) =>
        listener({ hostId: remoteHostId, workspaceKey: remoteHomeKey })
      )
      await vi.waitFor(() => {
        expect(mocks.toast.error).toHaveBeenCalledTimes(1)
      })
      expect(mocks.toast.error).toHaveBeenLastCalledWith('Bot is already moving between windows.')

      // commit_failed already emits ownership:moveFailed from main rollback, so no second toast.
      mocks.toast.error.mockClear()
      mocks.callRuntimeRpc.mockResolvedValueOnce({ ok: false, code: 'commit_failed' })
      moveRemoteListeners.forEach((listener) =>
        listener({ hostId: remoteHostId, workspaceKey: remoteHomeKey })
      )
      await vi.waitFor(() => {
        expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2)
      })
      expect(mocks.toast.error).not.toHaveBeenCalled()

      // Non-bot remote folder refusal uses the workspace move-failed message.
      mocks.callRuntimeRpc.mockResolvedValueOnce({ ok: false, code: 'workspace_archived' })
      moveRemoteListeners.forEach((listener) =>
        listener({ hostId: remoteHostId, workspaceKey: folderWorkspaceKey('fw-plain-remote') })
      )
      await vi.waitFor(() => {
        expect(mocks.toast.error).toHaveBeenCalledTimes(1)
      })
      expect(mocks.toast.error).toHaveBeenLastCalledWith(
        'Archived workspaces cannot be opened in a new window'
      )

      // RPC rejection surfaces an error toast instead of failing silently.
      mocks.toast.error.mockClear()
      mocks.callRuntimeRpc.mockRejectedValueOnce(new Error('Host disconnected'))
      moveRemoteListeners.forEach((listener) =>
        listener({ hostId: remoteHostId, workspaceKey: remoteHomeKey })
      )
      await vi.waitFor(() => {
        expect(mocks.toast.error).toHaveBeenCalledTimes(1)
      })
      expect(mocks.toast.error).toHaveBeenLastCalledWith('Host disconnected')
    } finally {
      unsubs.forEach((u) => u())
      setBotHostListing({
        hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
        updateNeeded: []
      })
    }
  })
})
