// @vitest-environment happy-dom
// End-to-end teammate desktop attention through the shared renderer attention path:
// banners, sounds, tray attention, local unread marks, Dock badge, teammate settings gating,
// tabless shared-bot chats, zero host read-mark RPCs, and quiet fallback on older owner hosts.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import {
  installSharedBotHostCatalog,
  sharedBotHostsAnswered
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { mergeFetchedFolderWorkspaceCatalog } from '@/store/folder-workspaces/folder-workspace-catalog'
import { mergeDetectedWorktreesForHost } from '@/store/slices/worktrees/listing/detected-worktree-host-merge'
import { countUnreadFolderRows } from '@/attention/unread/unread-badge-count'
import { resetStructuredAgentSessionTurnCompletionFeedsForTests } from '@/runtime/native-chat/status/structured-agent-session-turn-completion-feed'
import { acknowledgeStructuredAgentSessionAttention } from '@/runtime/native-chat/attention/structured-agent-session-attention-acknowledgment'
import { StructuredAgentSessionAttentionBridge } from './StructuredAgentSessionAttentionBridge'
import { isNotificationSourceEnabled } from '../../../../../../shared/notifications/notification-source-gate'
import type { Bot } from '../../../../../../shared/bot-types'
import type { DetectedWorktree } from '../../../../../../shared/worktree/types'
import type { AgentSessionTurnCompletionEvent } from '../../../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type {
  NotificationDispatchRequest,
  NotificationSettings
} from '../../../../../../shared/notifications/notification-settings-types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { sharedFolderWorkspaceId } from '../../../../../../shared/workspace/identity/shared-folder-workspace-id'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'

const SHARE_ID = 'share_alpha_1'
const SHARE_ENV = `shared-bot-${SHARE_ID}`
const SHARE_HOST = `runtime:${SHARE_ENV}` as const
const RAW_FOLDER_ID = 'folder-alpha-1'
const SCOPED_FOLDER_ID = sharedFolderWorkspaceId(SHARE_ID, RAW_FOLDER_ID)
const SHARED_HOME = folderWorkspaceKey(SCOPED_FOLDER_ID)
const OPEN_SESSION = 'alice-home-session-1'
const TABLESS_SESSION = 'alice-side-session-2'

type StreamHooks = {
  onEvent: (event: AgentSessionTurnCompletionEvent) => void
  onError: (error: unknown) => void
  onClose: () => void
}

const mocks = vi.hoisted(
  (): {
    subscribeCalls: number
    activeStreams: StreamHooks[]
    subscribeRejectWith: unknown
    subscribeEmitError: unknown
    rpcCalls: { method: string; params: unknown }[]
    playedSounds: { soundId: string; volume: number | null }[]
  } => ({
    subscribeCalls: 0,
    activeStreams: [],
    subscribeRejectWith: null,
    subscribeEmitError: null,
    rpcCalls: [],
    playedSounds: []
  })
)

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionTurnCompletions: async (
    _target: unknown,
    onEvent: StreamHooks['onEvent'],
    onError: StreamHooks['onError'],
    onClose: StreamHooks['onClose']
  ) => {
    mocks.subscribeCalls += 1
    if (mocks.subscribeRejectWith !== null) {
      throw mocks.subscribeRejectWith
    }
    const hooks = { onEvent, onError, onClose }
    mocks.activeStreams.push(hooks)
    if (mocks.subscribeEmitError !== null) {
      const error = mocks.subscribeEmitError
      queueMicrotask(() => {
        onError(error)
        onClose()
      })
    }
    return {
      unsubscribe: () => {
        const index = mocks.activeStreams.indexOf(hooks)
        if (index !== -1) {
          mocks.activeStreams.splice(index, 1)
        }
      }
    }
  }
}))

vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => ({
    activate: () => () => {},
    getSnapshot: () => new Map(),
    getNamingSnapshot: () => new Map(),
    getSessionObservation: () => 'live',
    subscribe: () => () => {},
    subscribeSession: () => () => {}
  })
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    mocks.rpcCalls.push({ method, params })
    throw new Error(`unexpected host rpc ${method}`)
  }
}))

vi.mock('@/lib/notifications/desktop-notification-sound', () => ({
  playDesktopNotificationSound: async (soundId: string, volume: number | null) => {
    mocks.playedSounds.push({ soundId, volume })
  }
}))

const SHARED_BOT: Bot = {
  id: 'bot-alpha',
  name: 'Alpha Helper',
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Bot catalog stamps runtime hostId on remote bots.
  hostId: SHARE_HOST as Bot['hostId'],
  folder: RAW_FOLDER_ID,
  folderWorkspaceId: SCOPED_FOLDER_ID,
  agent: 'claude',
  avatar: null,
  paused: false,
  // Mirrors botShareListedBots: host sends all-false placeholders for shared bots.
  notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: OPEN_SESSION,
  createdAt: 1,
  updatedAt: 1
}

let stopSharedCatalog: (() => void) | null = null
let dispatchedRequests: NotificationDispatchRequest[] = []
let deliverySettings: NotificationSettings
let nowMs = 1_760_000_000_000

async function setupTeammateEnv(settingsOverride?: Partial<NotificationSettings>) {
  dispatchedRequests = []
  nowMs = 1_760_000_000_000
  const defaults = getDefaultSettings('/tmp/teammate')
  deliverySettings = {
    ...defaults.notifications,
    enabled: true,
    agentTaskComplete: true,
    agentNeedsInput: true,
    suppressWhenFocused: false,
    customSoundId: 'ding',
    customSoundVolume: 0.7,
    ...settingsOverride
  }

  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      sharedBotHosts: {
        onChanged: () => () => {},
        list: async () => ({
          sharing: true,
          hosts: [
            {
              shareId: SHARE_ID,
              environmentId: SHARE_ENV,
              botId: SHARED_BOT.id,
              botName: SHARED_BOT.name,
              ownerName: 'Host Owner',
              link: 'live',
              accepting: false,
              holds: true,
              held: []
            }
          ],
          requests: []
        })
      },
      notifications: {
        dispatch: async (request: NotificationDispatchRequest) => {
          dispatchedRequests.push(request)
          return isNotificationSourceEnabled(deliverySettings, request.source, request.agentState)
            ? { delivered: true }
            : { delivered: false, reason: 'source-disabled' as const }
        },
        dismiss: async () => ({ dismissed: 0 }),
        settleStructuredPrompts: async () => {},
        structuredChatClosed: async () => {}
      }
    }
  })

  stopSharedCatalog = installSharedBotHostCatalog()
  await sharedBotHostsAnswered()

  useAppStore.setState({
    settings: { ...defaults, notifications: deliverySettings },
    activeWorktreeId: 'repo-local::/work/other',
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    projectGroups: [
      {
        id: 'group-bots',
        name: 'Agents',
        parentPath: null,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        executionHostId: SHARE_HOST,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    folderWorkspaces: [
      makeFolderWorkspace({
        id: SCOPED_FOLDER_ID,
        name: SHARED_BOT.name,
        projectGroupId: 'group-bots',
        executionHostId: SHARE_HOST,
        isUnread: false
      })
    ],
    unifiedTabsByWorktree: {
      [SHARED_HOME]: [
        makeStructuredChatTab({
          id: structuredAgentSessionTabId(OPEN_SESSION),
          entityId: OPEN_SESSION,
          worktreeId: SHARED_HOME,
          executionHostId: SHARE_HOST
        })
      ]
    },
    unreadAgentCompletionPanes: {},
    unreadTerminalTabs: {},
    workspaceUnreadRaisedByMarkers: {},
    workspacesMarkedUnreadByUser: {}
  })
  setBotHostListing({
    hosts: [
      { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
      { hostId: SHARE_HOST, state: 'live' }
    ],
    updateNeeded: []
  })
  publishBots([], undefined, LOCAL_EXECUTION_HOST_ID)
  publishBots([SHARED_BOT], undefined, SHARE_HOST)
}

beforeEach(() => {
  mocks.subscribeCalls = 0
  mocks.activeStreams.length = 0
  mocks.subscribeRejectWith = null
  mocks.subscribeEmitError = null
  mocks.rpcCalls.length = 0
  mocks.playedSounds.length = 0
  resetStructuredAgentSessionTurnCompletionFeedsForTests()
})

afterEach(() => {
  cleanup()
  resetStructuredAgentSessionTurnCompletionFeedsForTests()
  stopSharedCatalog?.()
  stopSharedCatalog = null
  publishBots([], undefined, SHARE_HOST)
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('teammate shared-agent desktop attention', () => {
  it('delivers banners, sound, tray attention, unread marks, and Dock badge for own completion and needs-input (open tab and tabless chat) with zero host write RPCs', async () => {
    await setupTeammateEnv()
    const view = render(<StructuredAgentSessionAttentionBridge />)
    await act(async () => {})

    // One shared stream covers both the open tab and tabless shared-bot chats.
    expect(mocks.subscribeCalls).toBe(1)
    expect(mocks.activeStreams).toHaveLength(1)

    const emit = (event: AgentSessionTurnCompletionEvent) => {
      for (const stream of mocks.activeStreams) {
        stream.onEvent(event)
      }
    }

    // 1. Open Home chat finishes -> banner + sound + tray + unread + Dock badge, forwarded to mobile, no host RPC.
    await act(async () => {
      emit({
        type: 'completion',
        completion: {
          sessionId: OPEN_SESSION,
          scope: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            wslDistro: null,
            workspaceId: SHARED_HOME,
            workspaceKind: 'folder'
          },
          turnId: 'turn-1',
          outcome: 'success',
          completedAt: nowMs
        }
      })
      await Promise.resolve()
    })

    expect(dispatchedRequests).toHaveLength(1)
    expect(dispatchedRequests[0].worktreeLabel).toBe(SHARED_BOT.name)
    expect(dispatchedRequests[0].agentState).toBe('done')
    expect(dispatchedRequests[0].executionHost).toBe(SHARE_HOST)
    expect(dispatchedRequests[0].paneKey).toBe(chatPaneKey(OPEN_SESSION))
    expect(dispatchedRequests[0].mobileDeliveredByHost).toBeUndefined()
    expect(mocks.playedSounds).toEqual([{ soundId: 'ding', volume: 0.7 }])
    expect(useAppStore.getState().unreadAgentCompletionPanes[chatPaneKey(OPEN_SESSION)]).toBe(
      'agent-completion'
    )
    expect(useAppStore.getState().folderWorkspaces[0].isUnread).toBe(true)
    expect(
      countUnreadFolderRows({
        folders: useAppStore.getState().folderWorkspaces,
        projectGroups: useAppStore.getState().projectGroups,
        visibleHostIds: null,
        defaultHostId: LOCAL_EXECUTION_HOST_ID,
        hiddenOtherDevicePairings: null
      })
    ).toBe(1)
    expect(mocks.rpcCalls).toEqual([])

    // Local unread and newer local lastActivityAt survive a host folderWorkspace.list refresh.
    const stampedActivity = useAppStore.getState().folderWorkspaces[0].lastActivityAt
    expect(stampedActivity).toBeGreaterThan(100)
    const refreshed = mergeFetchedFolderWorkspaceCatalog(
      {
        hostId: SHARE_HOST,
        folderWorkspaces: [
          makeFolderWorkspace({
            id: SCOPED_FOLDER_ID,
            name: SHARED_BOT.name,
            projectGroupId: 'group-bots',
            executionHostId: SHARE_HOST,
            isUnread: false,
            lastActivityAt: 100
          })
        ]
      },
      useAppStore.getState().folderWorkspaces,
      useAppStore.getState().projectGroups
    )
    expect(refreshed.folderWorkspaces[0].isUnread).toBe(true)
    expect(refreshed.folderWorkspaces[0].lastActivityAt).toBe(stampedActivity)

    // Hidden detected shared worktrees also keep local unread and newer lastActivityAt on refresh.
    const hiddenWtBase: Omit<DetectedWorktree, 'isUnread' | 'lastActivityAt'> = {
      id: 'repo-alpha::/work/hidden',
      repoId: 'repo-alpha',
      path: '/work/hidden',
      head: 'abc123',
      branch: 'refs/heads/feat',
      isBare: false,
      isMainWorktree: false,
      displayName: 'hidden',
      comment: '',
      linkedIssue: null,
      linkedLinearIssue: null,
      linkedPR: null,
      isArchived: false,
      isPinned: false,
      sortOrder: 0,
      hostId: SHARE_HOST,
      ownership: 'orca-managed',
      selectedCheckout: false,
      visible: false
    }
    const mergedDetected = mergeDetectedWorktreesForHost(
      {
        repoId: 'repo-alpha',
        authoritative: true,
        source: 'git',
        worktrees: [{ ...hiddenWtBase, isUnread: true, lastActivityAt: stampedActivity }]
      },
      {
        repoId: 'repo-alpha',
        authoritative: true,
        source: 'git',
        worktrees: [{ ...hiddenWtBase, isUnread: false, lastActivityAt: 100 }]
      },
      SHARE_HOST,
      {}
    )
    expect(mergedDetected.worktrees[0].isUnread).toBe(true)
    expect(mergedDetected.worktrees[0].lastActivityAt).toBe(stampedActivity)

    // 2. Tabless side chat needs input -> banner + sound + unread through the same path.
    await act(async () => {
      emit({
        type: 'prompt',
        prompt: {
          sessionId: TABLESS_SESSION,
          scope: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            wslDistro: null,
            workspaceId: SHARED_HOME,
            workspaceKind: 'folder'
          },
          promptId: 'prompt-1',
          raisedAt: nowMs
        }
      })
      await Promise.resolve()
    })

    expect(dispatchedRequests).toHaveLength(2)
    expect(dispatchedRequests[1].agentState).toBe('blocked')
    expect(dispatchedRequests[1].executionHost).toBe(SHARE_HOST)
    expect(dispatchedRequests[1].paneKey).toBe(chatPaneKey(TABLESS_SESSION))
    expect(dispatchedRequests[1].mobileDeliveredByHost).toBeUndefined()
    expect(useAppStore.getState().unreadAgentCompletionPanes[chatPaneKey(TABLESS_SESSION)]).toBe(
      'agent-completion'
    )

    // 3. Reading on screen clears local unread without touching the owner's host.
    await act(async () => {
      useAppStore.getState().readOnScreenAttention(
        {
          workspaceIds: [SHARED_HOME],
          targets: [
            {
              worktreeId: SHARED_HOME,
              tabId: structuredAgentSessionTabId(OPEN_SESSION),
              sessionId: OPEN_SESSION
            },
            {
              worktreeId: SHARED_HOME,
              tabId: structuredAgentSessionTabId(TABLESS_SESSION),
              sessionId: TABLESS_SESSION
            }
          ]
        },
        { screenArrived: true, markersRead: true }
      )
      await acknowledgeStructuredAgentSessionAttention(
        { kind: 'environment', environmentId: SHARE_ENV },
        OPEN_SESSION,
        { epoch: 'epoch-1', sequence: 1 }
      )
    })
    expect(useAppStore.getState().folderWorkspaces[0].isUnread).toBe(false)
    expect(mocks.rpcCalls).toEqual([])

    // 4. Explicit unread toggles route through the folder writer locally with zero host RPCs.
    const markResult = await useAppStore
      .getState()
      .updateWorktreeMeta(SHARED_HOME, { isUnread: true }, { executionHostId: SHARE_HOST })
    expect(markResult).toEqual({ ok: true })
    expect(useAppStore.getState().folderWorkspaces[0].isUnread).toBe(true)
    const clearResult = await useAppStore
      .getState()
      .updateWorktreeMeta(SHARED_HOME, { isUnread: false }, { executionHostId: SHARE_HOST })
    expect(clearResult).toEqual({ ok: true })
    expect(useAppStore.getState().folderWorkspaces[0].isUnread).toBe(false)
    expect(mocks.rpcCalls).toEqual([])

    view.unmount()
  })

  it('uses the teammate’s own desktop notification settings to gate banners and sounds', async () => {
    await setupTeammateEnv({ agentTaskComplete: false, agentNeedsInput: true })
    const view = render(<StructuredAgentSessionAttentionBridge />)
    await act(async () => {})

    const emit = (event: AgentSessionTurnCompletionEvent) => {
      for (const stream of mocks.activeStreams) {
        stream.onEvent(event)
      }
    }

    // Completion disabled in teammate's own settings -> unread still marks, banner & sound suppressed.
    await act(async () => {
      emit({
        type: 'completion',
        completion: {
          sessionId: OPEN_SESSION,
          scope: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            wslDistro: null,
            workspaceId: SHARED_HOME,
            workspaceKind: 'folder'
          },
          turnId: 'turn-muted',
          outcome: 'success',
          completedAt: nowMs
        }
      })
      await Promise.resolve()
    })
    expect(dispatchedRequests).toHaveLength(1)
    expect(mocks.playedSounds).toHaveLength(0)
    expect(useAppStore.getState().folderWorkspaces[0].isUnread).toBe(true)

    // Needs-input enabled in teammate's own settings -> banner & sound fire.
    await act(async () => {
      emit({
        type: 'prompt',
        prompt: {
          sessionId: OPEN_SESSION,
          scope: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            wslDistro: null,
            workspaceId: SHARED_HOME,
            workspaceKind: 'folder'
          },
          promptId: 'prompt-allowed',
          raisedAt: nowMs
        }
      })
      await Promise.resolve()
    })
    expect(dispatchedRequests).toHaveLength(2)
    expect(mocks.playedSounds).toHaveLength(1)

    view.unmount()
  })

  it('fails quietly with no errors or retry storm when talking to an older owner host that refuses the stream', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.subscribeEmitError = {
      code: 'forbidden',
      message:
        "Method 'agentSession.subscribeTurnCompletions' is not available to a shared agent's teammates"
    }

    await setupTeammateEnv()
    const view = render(<StructuredAgentSessionAttentionBridge />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mocks.subscribeCalls).toBe(1)

    // Advance well past reconnect backoff — must not retry or log.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(mocks.subscribeCalls).toBe(1)
    expect(warnSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()

    // Old host leaking isUnread: true on folderWorkspace.list is also ignored on merge.
    const merged = mergeFetchedFolderWorkspaceCatalog(
      {
        hostId: SHARE_HOST,
        folderWorkspaces: [
          makeFolderWorkspace({
            id: SCOPED_FOLDER_ID,
            name: SHARED_BOT.name,
            projectGroupId: 'group-bots',
            executionHostId: SHARE_HOST,
            isUnread: true
          })
        ]
      },
      useAppStore.getState().folderWorkspaces,
      useAppStore.getState().projectGroups
    )
    expect(merged.folderWorkspaces[0].isUnread).toBe(false)

    view.unmount()
  })
})
