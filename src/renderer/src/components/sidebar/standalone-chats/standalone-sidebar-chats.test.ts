import { describe, expect, it } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  THREAD_HOME_GROUP_PREFIX,
  UNNAMED_THREAD_HOME
} from '#shared/folder-workspaces/thread-home'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { listsThreadHomes, SHARED_THREAD_HOME_NAME } from '../worktree-list/listing/no-project-rows'
import {
  createStandaloneSidebarChatsSelector,
  resolveNewStandaloneChatHostId,
  resolveStandaloneChatActionTarget,
  selectStandaloneSidebarChats,
  showsStandaloneChatsSection,
  summarizeStandaloneSidebarChats
} from './standalone-sidebar-chats'

const THREAD_HOME_GROUP = `${THREAD_HOME_GROUP_PREFIX}local`
const REMOTE_HOST: ExecutionHostId = 'runtime:env-remote'
const RELAYED_WSL_HOST: ExecutionHostId = 'runtime:env-wsl-relayed'

function makeChatTab(worktreeId: string, sessionId: string, overrides: Partial<Tab> = {}): Tab {
  return {
    id: overrides.id ?? `tab-${sessionId}`,
    entityId: sessionId,
    groupId: overrides.groupId ?? 'group-root',
    worktreeId,
    contentType: 'agent-session',
    label: overrides.label ?? 'Chat',
    customLabel: overrides.customLabel ?? null,
    color: overrides.color ?? null,
    sortOrder: overrides.sortOrder ?? 0,
    createdAt: overrides.createdAt ?? 100,
    agentSessionAgent: overrides.agentSessionAgent ?? 'claude',
    ...overrides
  }
}

function makeStatus(paneKey: string, overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    paneKey,
    state: overrides.state ?? 'done',
    prompt: overrides.prompt ?? '',
    updatedAt: overrides.updatedAt ?? 1000,
    stateStartedAt: overrides.stateStartedAt ?? 1000,
    stateHistory: overrides.stateHistory ?? [],
    agentType: overrides.agentType ?? 'claude',
    ...overrides
  }
}

describe('standalone sidebar chats partitioning and selection', () => {
  it('includes standalone non-project chats and excludes projects, bots, workers, and archived rows by default', () => {
    const openStandalone = makeFolderWorkspace({
      id: '11111111-1111-4111-8111-111111111111',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Release checklist',
      folderPath: '/profile/threads/11111111-1111-4111-8111-111111111111',
      lastActivityAt: 500,
      updatedAt: 500,
      createdAt: 100
    })
    const savedClosedStandalone = makeFolderWorkspace({
      id: '22222222-2222-4222-8222-222222222222',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Draft architecture notes',
      folderPath: '/profile/threads/22222222-2222-4222-8222-222222222222',
      lastActivityAt: 300,
      updatedAt: 300,
      createdAt: 100
    })
    const archivedStandalone = makeFolderWorkspace({
      id: '33333333-3333-4333-8333-333333333333',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Old brainstorm',
      folderPath: '/profile/threads/33333333-3333-4333-8333-333333333333',
      isArchived: true,
      lastActivityAt: 900,
      updatedAt: 900
    })
    const projectFolder = makeFolderWorkspace({
      id: 'project-folder',
      projectGroupId: 'group-work',
      name: 'Backend API',
      folderPath: '/work/backend',
      lastActivityAt: 950
    })
    const taskFolder = makeFolderWorkspace({
      id: '44444444-4444-4444-8444-444444444444',
      projectGroupId: THREAD_HOME_GROUP,
      projectId: 'project-1',
      name: 'Attached task folder',
      folderPath: '/profile/threads/44444444-4444-4444-8444-444444444444',
      lastActivityAt: 960
    })
    const botOwned = makeFolderWorkspace({
      id: '55555555-5555-4555-8555-555555555555',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Bot side workspace',
      folderPath: '/profile/threads/55555555-5555-4555-8555-555555555555',
      botOwner: { installationId: 'inst-local', botId: 'bot-1', how: 'created' },
      lastActivityAt: 970
    })
    const botHome = makeFolderWorkspace({
      id: '66666666-6666-4666-8666-666666666666',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Builder Bot',
      folderPath: '/profile/bots/builder',
      lastActivityAt: 980
    })
    const workerWorkspace = makeFolderWorkspace({
      id: '77777777-7777-4777-8777-777777777777',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Orchestration worker',
      folderPath: '/profile/threads/77777777-7777-4777-8777-777777777777',
      orchestrationProvenance: {
        taskId: 'task-1'
      },
      lastActivityAt: 990
    })

    const openKey = folderWorkspaceKey(openStandalone.id)
    const result = selectStandaloneSidebarChats({
      folders: [
        openStandalone,
        savedClosedStandalone,
        archivedStandalone,
        projectFolder,
        taskFolder,
        botOwned,
        botHome,
        workerWorkspace
      ],
      unifiedTabsByWorktree: {
        [openKey]: [makeChatTab(openKey, 'sess-open', { label: 'Release checklist' })]
      },
      botHomeIdentities: new Set([`local|${folderWorkspaceKey(botHome.id)}`]),
      untitledLabel: 'New chat'
    })

    expect(result.chats.map((chat) => chat.folderWorkspaceId)).toEqual([
      openStandalone.id,
      savedClosedStandalone.id
    ])
    expect(result.chats[0]).toMatchObject({
      kind: 'folder',
      title: 'Release checklist',
      isOpen: true,
      tabId: 'tab-sess-open',
      sessionId: 'sess-open',
      hostId: 'local'
    })
    expect(result.chats[1]).toMatchObject({
      kind: 'folder',
      title: 'Draft architecture notes',
      isOpen: false,
      tabId: null,
      sessionId: null,
      hostId: 'local'
    })
    expect(result.archivedChats.map((chat) => chat.folderWorkspaceId)).toEqual([
      archivedStandalone.id
    ])
  })

  it('expands legacy shared Home into individual non-worker chat tabs and omits empty shared Home', () => {
    const populatedHome = makeFolderWorkspace({
      id: 'legacy-home-1',
      projectGroupId: THREAD_HOME_GROUP,
      name: SHARED_THREAD_HOME_NAME,
      folderPath: '/profile/threads/home',
      lastActivityAt: 200
    })
    const emptyHome = makeFolderWorkspace({
      id: 'legacy-home-empty',
      projectGroupId: THREAD_HOME_GROUP,
      name: SHARED_THREAD_HOME_NAME,
      folderPath: '/profile/threads/home-empty',
      lastActivityAt: 999
    })
    const populatedKey = folderWorkspaceKey(populatedHome.id)
    const workerSessionId = 'sess-worker'
    const workerPaneKey = chatPaneKey(workerSessionId)

    const result = selectStandaloneSidebarChats({
      folders: [populatedHome, emptyHome],
      unifiedTabsByWorktree: {
        [populatedKey]: [
          makeChatTab(populatedKey, 'sess-alpha', {
            label: 'Alpha chat',
            createdAt: 400
          }),
          makeChatTab(populatedKey, workerSessionId, {
            label: 'Subagent worker',
            createdAt: 800
          }),
          makeChatTab(populatedKey, 'sess-beta', {
            customLabel: 'Renamed Beta',
            createdAt: 600
          })
        ]
      },
      runtimeAgentOrchestrationByPaneKey: {
        [workerPaneKey]: { taskId: 'task-1', dispatchId: 'disp-1' }
      },
      untitledLabel: 'New chat'
    })

    expect(result.chats.map((chat) => [chat.kind, chat.sessionId, chat.title])).toEqual([
      ['shared-home-tab', 'sess-beta', 'Renamed Beta'],
      ['shared-home-tab', 'sess-alpha', 'Alpha chat']
    ])
  })

  it('sorts by pinned then recent activity descending with deterministic tie-breakers', () => {
    const chatA = makeFolderWorkspace({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Beta topic',
      folderPath: '/profile/threads/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      lastActivityAt: 500,
      updatedAt: 500,
      createdAt: 200
    })
    const chatB = makeFolderWorkspace({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Alpha topic',
      folderPath: '/profile/threads/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      lastActivityAt: 500,
      updatedAt: 500,
      createdAt: 200
    })
    const chatPinned = makeFolderWorkspace({
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Pinned reference',
      folderPath: '/profile/threads/cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      isPinned: true,
      lastActivityAt: 100,
      updatedAt: 100,
      createdAt: 100
    })
    const chatLiveUpdate = makeFolderWorkspace({
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      projectGroupId: THREAD_HOME_GROUP,
      name: UNNAMED_THREAD_HOME,
      folderPath: '/profile/threads/dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      lastActivityAt: 200,
      updatedAt: 200,
      createdAt: 100
    })
    const liveKey = folderWorkspaceKey(chatLiveUpdate.id)
    const livePaneKey = chatPaneKey('sess-live')

    const result = selectStandaloneSidebarChats({
      folders: [chatA, chatB, chatPinned, chatLiveUpdate],
      unifiedTabsByWorktree: {
        [liveKey]: [makeChatTab(liveKey, 'sess-live', { label: 'Chat', createdAt: 250 })]
      },
      agentStatusByPaneKey: new Map([
        [
          livePaneKey,
          makeStatus(livePaneKey, { state: 'working', updatedAt: 900, stateStartedAt: 850 })
        ]
      ]),
      chatNamesBySessionId: new Map([['sess-live', 'Live streaming chat']]),
      untitledLabel: 'New chat'
    })

    expect(result.chats.map((chat) => [chat.folderWorkspaceId, chat.title])).toEqual([
      [chatPinned.id, 'Pinned reference'],
      [chatLiveUpdate.id, 'Live streaming chat'],
      [chatB.id, 'Alpha topic'],
      [chatA.id, 'Beta topic']
    ])
  })

  it('respects active host filter, preserves distinct local vs paired-server identities, and deduplicates relayed WSL copies', () => {
    const sharedId = '99999999-9999-4999-8999-999999999999'
    const localChat = makeFolderWorkspace({
      id: sharedId,
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Local notes',
      folderPath: `/local/threads/${sharedId}`,
      executionHostId: 'local',
      lastActivityAt: 400
    })
    const remoteChat = makeFolderWorkspace({
      id: sharedId,
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Server notes',
      folderPath: `/remote/threads/${sharedId}`,
      executionHostId: REMOTE_HOST,
      lastActivityAt: 600
    })
    const relayedCopy = makeFolderWorkspace({
      id: sharedId,
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Server notes',
      folderPath: `/remote/threads/${sharedId}`,
      executionHostId: RELAYED_WSL_HOST,
      lastActivityAt: 600
    })

    const allHosts = selectStandaloneSidebarChats({
      folders: [localChat, remoteChat, relayedCopy],
      unifiedTabsByWorktree: {},
      relayedWslCopies: {
        directHostByRelayedHost: new Map([[RELAYED_WSL_HOST, REMOTE_HOST]]),
        inUseIdentities: new Set()
      },
      untitledLabel: 'New chat'
    })
    expect(allHosts.chats.map((chat) => [chat.hostId, chat.title])).toEqual([
      [REMOTE_HOST, 'Server notes'],
      ['local', 'Local notes']
    ])
    expect(allHosts.chats[0].key).not.toBe(allHosts.chats[1].key)

    const remoteOnly = selectStandaloneSidebarChats({
      folders: [localChat, remoteChat],
      unifiedTabsByWorktree: {},
      visibleHostIds: new Set<ExecutionHostId>([REMOTE_HOST]),
      untitledLabel: 'New chat'
    })
    expect(remoteOnly.chats.map((chat) => [chat.hostId, chat.title])).toEqual([
      [REMOTE_HOST, 'Server notes']
    ])
  })

  it('aggregates working, needs-attention, and unread counts for the collapsed summary', () => {
    const waitingChat = makeFolderWorkspace({
      id: '10000000-0000-4000-8000-000000000001',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Needs approval',
      folderPath: '/profile/threads/10000000-0000-4000-8000-000000000001',
      lastActivityAt: 400
    })
    const workingChat = makeFolderWorkspace({
      id: '10000000-0000-4000-8000-000000000002',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Running script',
      folderPath: '/profile/threads/10000000-0000-4000-8000-000000000002',
      lastActivityAt: 300
    })
    const unreadChat = makeFolderWorkspace({
      id: '10000000-0000-4000-8000-000000000003',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Finished reply',
      folderPath: '/profile/threads/10000000-0000-4000-8000-000000000003',
      isUnread: true,
      lastActivityAt: 200
    })
    const archivedUnread = makeFolderWorkspace({
      id: '10000000-0000-4000-8000-000000000004',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Archived reply',
      folderPath: '/profile/threads/10000000-0000-4000-8000-000000000004',
      isArchived: true,
      isUnread: true,
      lastActivityAt: 500
    })
    const waitingKey = folderWorkspaceKey(waitingChat.id)
    const workingKey = folderWorkspaceKey(workingChat.id)

    const result = selectStandaloneSidebarChats({
      folders: [waitingChat, workingChat, unreadChat, archivedUnread],
      unifiedTabsByWorktree: {
        [waitingKey]: [makeChatTab(waitingKey, 'sess-wait')],
        [workingKey]: [makeChatTab(workingKey, 'sess-work')]
      },
      agentStatusByPaneKey: new Map([
        [
          chatPaneKey('sess-wait'),
          makeStatus(chatPaneKey('sess-wait'), { state: 'waiting', updatedAt: 410 })
        ],
        [
          chatPaneKey('sess-work'),
          makeStatus(chatPaneKey('sess-work'), { state: 'working', updatedAt: 310 })
        ]
      ]),
      untitledLabel: 'New chat'
    })

    expect(result.summary).toEqual({
      total: 3,
      needsAttention: 1,
      working: 1,
      unread: 1
    })
    expect(summarizeStandaloneSidebarChats(result.chats)).toEqual({
      total: 3,
      needsAttention: 1,
      working: 1,
      unread: 1
    })
  })

  it('routes open, rename, pin, archive, and delete targets to the exact owning host', () => {
    const remoteFolder = makeFolderWorkspace({
      id: '20000000-0000-4000-8000-000000000001',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Remote standalone chat',
      folderPath: '/remote/threads/20000000-0000-4000-8000-000000000001',
      executionHostId: REMOTE_HOST,
      lastActivityAt: 500
    })
    const legacyHome = makeFolderWorkspace({
      id: 'legacy-remote-home',
      projectGroupId: THREAD_HOME_GROUP,
      name: SHARED_THREAD_HOME_NAME,
      folderPath: '/remote/threads/home',
      executionHostId: REMOTE_HOST,
      lastActivityAt: 400
    })
    const remoteKey = folderWorkspaceKey(remoteFolder.id)
    const legacyKey = folderWorkspaceKey(legacyHome.id)
    const { chats } = selectStandaloneSidebarChats({
      folders: [remoteFolder, legacyHome],
      unifiedTabsByWorktree: {
        [remoteKey]: [
          makeChatTab(remoteKey, 'sess-remote-folder', { executionHostId: REMOTE_HOST })
        ],
        [legacyKey]: [
          makeChatTab(legacyKey, 'sess-legacy-tab', {
            executionHostId: REMOTE_HOST,
            label: 'Legacy remote chat'
          })
        ]
      },
      untitledLabel: 'New chat'
    })

    expect(resolveStandaloneChatActionTarget(chats[0])).toEqual({
      kind: 'folder',
      hostId: REMOTE_HOST,
      folderWorkspaceId: remoteFolder.id,
      workspaceKey: remoteKey,
      tabId: 'tab-sess-remote-folder',
      sessionId: 'sess-remote-folder',
      canArchive: true,
      canPin: true
    })
    expect(resolveStandaloneChatActionTarget(chats[1])).toEqual({
      kind: 'shared-home-tab',
      hostId: REMOTE_HOST,
      folderWorkspaceId: legacyHome.id,
      workspaceKey: legacyKey,
      tabId: 'tab-sess-legacy-tab',
      sessionId: 'sess-legacy-tab',
      canArchive: false,
      canPin: false
    })

    expect(resolveNewStandaloneChatHostId(new Set<ExecutionHostId>([REMOTE_HOST]))).toBe(
      REMOTE_HOST
    )
    expect(resolveNewStandaloneChatHostId(new Set<ExecutionHostId>(['ssh:box-1']))).toBeUndefined()
    expect(
      resolveNewStandaloneChatHostId(new Set<ExecutionHostId>(['local', REMOTE_HOST]))
    ).toBeUndefined()
    expect(resolveNewStandaloneChatHostId(null)).toBeUndefined()
  })

  it('preserves snapshot identity for unchanged standalone chats and avoids duplicate Workspaces listing in main window', () => {
    const selector = createStandaloneSidebarChatsSelector()
    const folder = makeFolderWorkspace({
      id: '30000000-0000-4000-8000-000000000001',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Stable chat',
      folderPath: '/profile/threads/30000000-0000-4000-8000-000000000001',
      lastActivityAt: 500
    })
    const first = selector({
      folders: [folder],
      unifiedTabsByWorktree: {},
      untitledLabel: 'New chat'
    })
    const second = selector({
      folders: [{ ...folder }],
      unifiedTabsByWorktree: {
        'worktree:unrelated': [makeChatTab('worktree:unrelated', 'sess-unrelated')]
      },
      untitledLabel: 'New chat'
    })
    expect(second).toBe(first)
    expect(second.chats[0]).toBe(first.chats[0])

    const unifiedSettings = { ...getDefaultSettings('/home/dev'), experimentalUnifiedSidebar: true }
    expect(listsThreadHomes(unifiedSettings, undefined)).toBe(false)
    expect(
      listsThreadHomes(unifiedSettings, {
        kind: 'workspace',
        windowKey: 'win-2',
        hostId: 'local',
        workspaceKey: folderWorkspaceKey(folder.id),
        repoId: null,
        snapshot: { claims: [], ownerByWorkspace: {} }
      })
    ).toBe(true)
    expect(
      showsStandaloneChatsSection({
        popoutWindow: false,
        showingAgents: false,
        threadListOnly: false,
        threadsSectionShown: false
      })
    ).toBe(true)
    expect(
      showsStandaloneChatsSection({
        popoutWindow: true,
        showingAgents: false,
        threadListOnly: false,
        threadsSectionShown: false
      })
    ).toBe(false)
    expect(
      showsStandaloneChatsSection({
        popoutWindow: false,
        showingAgents: false,
        threadListOnly: true,
        threadsSectionShown: false
      })
    ).toBe(false)
    expect(
      showsStandaloneChatsSection({
        popoutWindow: false,
        showingAgents: false,
        threadListOnly: false,
        threadsSectionShown: true
      })
    ).toBe(false)
  })
})
