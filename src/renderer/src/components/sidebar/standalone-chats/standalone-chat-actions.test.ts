import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { THREAD_HOME_GROUP_PREFIX } from '#shared/folder-workspaces/thread-home'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { buildWindowOwnershipLookup } from '#shared/window-ownership/window-ownership-lookup'
import type { SavedThread } from '../threads/thread-record'
import type { ThreadDeleteTarget } from '../workspace-actions/deletion/thread-workspace-delete'
import {
  getVisibleWorktreeShortcutTargets,
  setUnmountedStandaloneChatShortcutTargetsReader,
  setVisibleStandaloneChatShortcutTargets,
  setVisibleWorktreeShortcutTargets
} from '../worktree-list/listing/visible-worktrees'
import { deleteStandaloneChatFolder } from './standalone-chat-delete'
import { executeStandaloneChatOpen } from './standalone-chat-open'
import { shouldRestoreRowFocusAfterRename } from './standalone-chat-routing'
import {
  buildStandaloneChatShortcutTargets,
  shouldIncludeUnmountedStandaloneChatShortcuts
} from './standalone-chat-shortcuts'
import { indexResumableSavedThreads } from './standalone-saved-threads'
import {
  selectStandaloneSidebarChats,
  type StandaloneSidebarChat
} from './standalone-sidebar-chats'

const THREAD_HOME_GROUP = `${THREAD_HOME_GROUP_PREFIX}local`
const REMOTE_HOST: ExecutionHostId = 'runtime:env-remote'
const identityTranslate: Translate = (_key, defaultValue) => defaultValue ?? ''

function makeStandaloneChat(overrides: Partial<StandaloneSidebarChat> = {}): StandaloneSidebarChat {
  const folderWorkspaceId = overrides.folderWorkspaceId ?? '70000000-0000-4000-8000-000000000001'
  const hostId = overrides.hostId ?? 'local'
  const workspaceKey = overrides.workspaceKey ?? folderWorkspaceKey(folderWorkspaceId)
  return {
    key: overrides.key ?? `${hostId}|${workspaceKey}`,
    kind: overrides.kind ?? 'folder',
    hostId,
    folderWorkspaceId,
    workspaceKey,
    tabId: overrides.tabId ?? null,
    sessionId: overrides.sessionId ?? null,
    paneKey: overrides.paneKey ?? null,
    title: overrides.title ?? 'Saved chat',
    agentType: overrides.agentType ?? 'claude',
    status: overrides.status ?? 'idle',
    unread: overrides.unread ?? false,
    isOpen: overrides.isOpen ?? false,
    isActive: overrides.isActive ?? false,
    isPinned: overrides.isPinned ?? false,
    isArchived: overrides.isArchived ?? false,
    lastActivityAt: overrides.lastActivityAt ?? 500,
    updatedAt: overrides.updatedAt ?? 500,
    createdAt: overrides.createdAt ?? 100,
    reopenableThread: overrides.reopenableThread ?? null
  }
}

afterEach(() => {
  setVisibleStandaloneChatShortcutTargets(null)
  setVisibleWorktreeShortcutTargets(null)
  setUnmountedStandaloneChatShortcutTargetsReader(null)
})

describe('standalone chat open and reopen routing', () => {
  it('routes closed chats with a resumable saved thread through reopenThread after unarchiving', async () => {
    const folderId = '71000000-0000-4000-8000-000000000001'
    const workspaceKey = folderWorkspaceKey(folderId)
    const saved: SavedThread = {
      key: `saved-${folderId}`,
      host: REMOTE_HOST,
      workspace: workspaceKey,
      agent: 'claude',
      title: 'Saved remote chat',
      at: 600,
      chat: 'sess-saved-remote',
      provider: null,
      pane: chatPaneKey('sess-saved-remote')
    }
    const chat = makeStandaloneChat({
      folderWorkspaceId: folderId,
      hostId: REMOTE_HOST,
      workspaceKey,
      isOpen: false,
      isArchived: true,
      reopenableThread: saved
    })
    const calls: string[] = []
    let reopenedWith: SavedThread | null = null

    await executeStandaloneChatOpen({
      chat,
      onOpenChat: () => calls.push('onOpenChat'),
      confirm: vi.fn(async () => true),
      t: identityTranslate,
      deps: {
        unarchiveFolder: async (id, hostId) => {
          calls.push(`unarchive:${hostId}:${id}`)
          return true
        },
        activateFolder: () => {
          calls.push('activateFolder')
          return { opened: true }
        },
        activateTab: () => {
          calls.push('activateTab')
        },
        acknowledgeUnread: () => {
          calls.push('acknowledgeUnread')
        },
        isOwnerStale: () => () => false,
        watchNavigationIntent: () => ({ moved: () => false, stop: () => {} }),
        cancelPendingBotOpen: () => calls.push('cancelPendingBotOpen'),
        reopenSavedThread: async (row) => {
          reopenedWith = row
          calls.push(`reopen:${row.host}:${row.chat}`)
        },
        notifyError: (message) => calls.push(`error:${message}`),
        beginOpenController: () => new AbortController(),
        clearOpenController: () => {}
      }
    })

    expect(reopenedWith).toEqual(saved)
    expect(calls).toEqual([
      'onOpenChat',
      `unarchive:${REMOTE_HOST}:${folderId}`,
      'cancelPendingBotOpen',
      `reopen:${REMOTE_HOST}:sess-saved-remote`
    ])
  })

  it('activates a closed standalone folder directly when no resumable saved thread exists', async () => {
    const folderId = '72000000-0000-4000-8000-000000000001'
    const chat = makeStandaloneChat({
      folderWorkspaceId: folderId,
      hostId: 'local',
      isOpen: false,
      reopenableThread: null
    })
    const calls: string[] = []

    await executeStandaloneChatOpen({
      chat,
      onOpenChat: () => calls.push('onOpenChat'),
      confirm: vi.fn(async () => true),
      t: identityTranslate,
      deps: {
        unarchiveFolder: async () => true,
        activateFolder: (id, hostId) => {
          calls.push(`activateFolder:${hostId}:${id}`)
          return { opened: true }
        },
        activateTab: () => calls.push('activateTab'),
        acknowledgeUnread: () => calls.push('acknowledgeUnread'),
        isOwnerStale: () => () => false,
        watchNavigationIntent: () => ({ moved: () => false, stop: () => {} }),
        cancelPendingBotOpen: () => calls.push('cancelPendingBotOpen'),
        reopenSavedThread: async () => {
          calls.push('reopen')
        },
        notifyError: (message) => calls.push(`error:${message}`),
        beginOpenController: () => new AbortController(),
        clearOpenController: () => {}
      }
    })

    expect(calls).toEqual(['onOpenChat', `activateFolder:local:${folderId}`])
  })

  it('cancels a pending archived chat open when another chat opens before unarchiveFolder resolves', async () => {
    const folderA = '74000000-0000-4000-8000-000000000001'
    const folderB = '74000000-0000-4000-8000-000000000002'
    const savedA: SavedThread = {
      key: `saved-${folderA}`,
      host: 'local',
      workspace: folderWorkspaceKey(folderA),
      agent: 'claude',
      title: 'Archived reopenable A',
      at: 500,
      chat: 'sess-archived-a',
      provider: null,
      pane: chatPaneKey('sess-archived-a')
    }
    const archivedReopenableA = makeStandaloneChat({
      folderWorkspaceId: folderA,
      hostId: 'local',
      isOpen: false,
      isArchived: true,
      reopenableThread: savedA
    })
    const archivedFolderOnlyA = makeStandaloneChat({
      folderWorkspaceId: folderA,
      hostId: 'local',
      isOpen: false,
      isArchived: true,
      reopenableThread: null
    })
    const chatB = makeStandaloneChat({
      folderWorkspaceId: folderB,
      hostId: 'local',
      isOpen: true,
      tabId: 'tab-b',
      sessionId: 'sess-b'
    })

    for (const archivedA of [archivedReopenableA, archivedFolderOnlyA]) {
      const calls: string[] = []
      let resolveUnarchiveA: ((value: boolean) => void) | undefined
      let activeController: AbortController | null = null
      const sharedDeps = {
        unarchiveFolder: () =>
          new Promise<boolean>((resolve) => {
            resolveUnarchiveA = resolve
          }),
        activateFolder: (id: string) => {
          calls.push(`activateFolder:${id}`)
          return { opened: true as const }
        },
        activateTab: ({ sessionId }: { sessionId: string }) => {
          calls.push(`activateTab:${sessionId}`)
        },
        acknowledgeUnread: () => {},
        isOwnerStale: () => () => false,
        watchNavigationIntent: () => ({ moved: () => false, stop: () => {} }),
        cancelPendingBotOpen: () => {},
        reopenSavedThread: async (row: SavedThread) => {
          calls.push(`reopen:${row.chat}`)
        },
        notifyError: (message: string) => calls.push(`error:${message}`),
        beginOpenController: () => {
          activeController?.abort()
          const next = new AbortController()
          activeController = next
          return next
        },
        clearOpenController: (controller: AbortController) => {
          if (activeController === controller) {
            activeController = null
          }
        }
      }

      const openAPromise = executeStandaloneChatOpen({
        chat: archivedA,
        onOpenChat: () => calls.push('onOpenChat:A'),
        confirm: vi.fn(async () => true),
        t: identityTranslate,
        deps: sharedDeps
      })
      await executeStandaloneChatOpen({
        chat: chatB,
        onOpenChat: () => calls.push('onOpenChat:B'),
        confirm: vi.fn(async () => true),
        t: identityTranslate,
        deps: sharedDeps
      })
      resolveUnarchiveA?.(true)
      await openAPromise

      expect(calls).toEqual([
        'onOpenChat:A',
        'onOpenChat:B',
        `activateFolder:${folderB}`,
        'activateTab:sess-b'
      ])
    }
  })

  it('reconciles saved history and recentlyClosedChatTabsByWorktree by real close recency without using folder clocks', () => {
    const folderId = '75000000-0000-4000-8000-000000000001'
    const workspaceKey = folderWorkspaceKey(folderId)
    const folder = makeFolderWorkspace({
      id: folderId,
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Multi-session standalone chat',
      folderPath: `/local/threads/${folderId}`,
      executionHostId: 'local',
      lastActivityAt: 50_000,
      updatedAt: 50_000
    })
    const savedOlder: SavedThread = {
      key: `saved-older-${folderId}`,
      host: 'local',
      workspace: workspaceKey,
      agent: 'claude',
      title: 'Older conversation A',
      at: 400,
      chat: 'sess-a',
      provider: null,
      pane: chatPaneKey('sess-a')
    }
    const savedNewer: SavedThread = {
      ...savedOlder,
      key: `saved-newer-${folderId}`,
      at: 900
    }

    // Newer closed chat B overrides older saved history A.
    const newerRecent = selectStandaloneSidebarChats({
      folders: [folder],
      unifiedTabsByWorktree: {},
      savedThreadsByWorkspaceHost: new Map([[`local|${workspaceKey}`, savedOlder]]),
      recentlyClosedChatTabsByWorktree: {
        [workspaceKey]: [
          {
            sessionId: 'sess-b',
            executionHostId: 'local',
            agent: 'codex',
            closedAt: 900
          }
        ]
      },
      untitledLabel: 'New chat'
    })
    expect(newerRecent.chats[0]?.reopenableThread?.chat).toBe('sess-b')

    // Genuinely newer saved history A beats older closed chat B.
    const newerSaved = selectStandaloneSidebarChats({
      folders: [folder],
      unifiedTabsByWorktree: {},
      savedThreadsByWorkspaceHost: new Map([[`local|${workspaceKey}`, savedNewer]]),
      recentlyClosedChatTabsByWorktree: {
        [workspaceKey]: [
          {
            sessionId: 'sess-b',
            executionHostId: 'local',
            agent: 'codex',
            closedAt: 400
          }
        ]
      },
      untitledLabel: 'New chat'
    })
    expect(newerSaved.chats[0]?.reopenableThread?.chat).toBe('sess-a')

    // Undated fallback B must not inherit folder.lastActivityAt (50_000) to override saved A (400).
    const undatedFallback = selectStandaloneSidebarChats({
      folders: [folder],
      unifiedTabsByWorktree: {},
      savedThreadsByWorkspaceHost: new Map([[`local|${workspaceKey}`, savedOlder]]),
      recentlyClosedChatTabsByWorktree: {
        [workspaceKey]: [
          {
            sessionId: 'sess-b',
            executionHostId: 'local',
            agent: 'codex'
          }
        ]
      },
      untitledLabel: 'New chat'
    })
    expect(undatedFallback.chats[0]?.reopenableThread?.chat).toBe('sess-a')
  })

  it('indexes only non-deleted resumable saved threads per host-qualified workspace keeping the newest record', () => {
    const workspace = folderWorkspaceKey('73000000-0000-4000-8000-000000000001')
    const older: SavedThread = {
      key: 'a-old',
      host: REMOTE_HOST,
      workspace,
      agent: 'claude',
      title: 'Old',
      at: 100,
      chat: 'sess-old',
      provider: null,
      pane: chatPaneKey('sess-old')
    }
    const newer: SavedThread = {
      key: 'b-new',
      host: REMOTE_HOST,
      workspace,
      agent: 'claude',
      title: 'New',
      at: 500,
      chat: 'sess-new',
      provider: null,
      pane: chatPaneKey('sess-new')
    }
    const deleted: SavedThread = {
      ...newer,
      key: 'c-deleted',
      at: 900,
      deleted: true
    }
    const pendingClose: SavedThread = {
      ...newer,
      key: 'd-pending',
      at: 950,
      pendingClose: { kind: 'chat' }
    }
    const localOther: SavedThread = {
      ...older,
      key: 'e-local',
      host: 'local',
      chat: 'sess-local',
      pane: chatPaneKey('sess-local')
    }

    const index = indexResumableSavedThreads([older, newer, deleted, pendingClose, localOther])
    expect(index.get(`${REMOTE_HOST}|${workspace}`)).toEqual(newer)
    expect(index.get(`local|${workspace}`)).toEqual(localOther)
  })
})

describe('standalone chat guarded folder deletion', () => {
  it('delegates standard standalone thread folders through threadDeleteTargets and requestThreadDelete', async () => {
    const folderId = '81000000-0000-4000-8000-000000000001'
    const folder = makeFolderWorkspace({
      id: folderId,
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Standard thread',
      folderPath: `/profile/threads/${folderId}`,
      executionHostId: REMOTE_HOST
    })
    const chat = makeStandaloneChat({
      folderWorkspaceId: folderId,
      hostId: REMOTE_HOST,
      title: 'Standard thread'
    })
    const pinnedTarget: ThreadDeleteTarget = {
      folderWorkspaceId: folderId,
      executionHostId: REMOTE_HOST,
      folderPath: folder.folderPath,
      ownerChanged: () => false
    }
    const requested: ThreadDeleteTarget[][] = []
    let fallbackCalled = false

    await deleteStandaloneChatFolder({
      chat,
      confirm: vi.fn(async () => true),
      t: identityTranslate,
      deps: {
        selectFolder: () => folder,
        buildThreadDeleteTargets: () => [pinnedTarget],
        requestThreadDelete: async (targets) => {
          requested.push([...targets])
        },
        isBlockedByUnsavedFiles: async () => false,
        isBlockedByUnsavedFilesSync: () => false,
        waitForChatDrafts: async () => {},
        areChatDraftsLoaded: () => true,
        collectLostTexts: () => ({ chatDrafts: 1, savedTerminals: 0, keptFiles: [] }),
        skipDeleteConfirmEnabled: () => true,
        isTargetStillCurrent: () => true,
        deleteGuardedFolder: async () => {
          fallbackCalled = true
          return true
        },
        persistSkipConfirm: () => {},
        notifyError: () => {}
      }
    })

    expect(requested).toEqual([[pinnedTarget]])
    expect(fallbackCalled).toBe(false)
  })

  it('guards non-thread-worktree standalone folders against unsent drafts and host re-pairing', async () => {
    const legacyFolder = makeFolderWorkspace({
      id: 'legacy-home-renamed',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Renamed Home',
      folderPath: '/profile/threads/home',
      executionHostId: REMOTE_HOST,
      pendingFirstAgentMessageRename: false
    })
    const chat = makeStandaloneChat({
      folderWorkspaceId: legacyFolder.id,
      hostId: REMOTE_HOST,
      title: 'Renamed Home'
    })
    let ownerChanged = false
    const pinnedTarget: ThreadDeleteTarget = {
      folderWorkspaceId: legacyFolder.id,
      executionHostId: REMOTE_HOST,
      folderPath: legacyFolder.folderPath,
      ownerChanged: () => ownerChanged
    }
    const confirmDescriptions: string[] = []
    const capturedStillValid: (() => boolean)[] = []
    let capturedPreserveDrafts: boolean | undefined

    await deleteStandaloneChatFolder({
      chat,
      confirm: vi.fn(async (options) => {
        confirmDescriptions.push(options.description ?? '')
        // Simulate server re-pairing while the confirmation dialog is open.
        ownerChanged = true
        return true
      }),
      t: identityTranslate,
      deps: {
        selectFolder: () => legacyFolder,
        buildThreadDeleteTargets: () => [pinnedTarget],
        requestThreadDelete: async () => {
          throw new Error('non-thread-worktree folder must not go through requestThreadDelete')
        },
        isBlockedByUnsavedFiles: async () => false,
        isBlockedByUnsavedFilesSync: () => false,
        waitForChatDrafts: async () => {},
        areChatDraftsLoaded: () => true,
        collectLostTexts: () => ({ chatDrafts: 2, savedTerminals: 0, keptFiles: [] }),
        skipDeleteConfirmEnabled: () => true,
        isTargetStillCurrent: (target) => !target.ownerChanged(),
        deleteGuardedFolder: async (_folderId, _hostId, threadDelete) => {
          capturedStillValid.push(threadDelete.stillValid)
          capturedPreserveDrafts = threadDelete.preserveUnsentChatDrafts
          return threadDelete.stillValid()
        },
        persistSkipConfirm: () => {},
        notifyError: () => {}
      }
    })

    // Unsent drafts forced confirmation even though skipDeleteThreadConfirm was true.
    expect(confirmDescriptions).toHaveLength(1)
    expect(capturedStillValid).toHaveLength(1)
    expect(capturedStillValid[0]?.()).toBe(false)
    expect(capturedPreserveDrafts).toBeUndefined()
  })

  it('skips confirmation with preserveUnsentChatDrafts when skipDeleteThreadConfirm is enabled and no unsent drafts exist', async () => {
    const legacyFolder = makeFolderWorkspace({
      id: 'legacy-home-clean',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Clean renamed Home',
      folderPath: '/profile/threads/home',
      executionHostId: 'local',
      pendingFirstAgentMessageRename: false
    })
    const chat = makeStandaloneChat({
      folderWorkspaceId: legacyFolder.id,
      hostId: 'local',
      title: 'Clean renamed Home'
    })
    const pinnedTarget: ThreadDeleteTarget = {
      folderWorkspaceId: legacyFolder.id,
      executionHostId: 'local',
      folderPath: legacyFolder.folderPath,
      ownerChanged: () => false
    }
    let prompted = false
    let capturedPreserveDrafts: boolean | undefined

    await deleteStandaloneChatFolder({
      chat,
      confirm: vi.fn(async () => {
        prompted = true
        return true
      }),
      t: identityTranslate,
      deps: {
        selectFolder: () => legacyFolder,
        buildThreadDeleteTargets: () => [pinnedTarget],
        requestThreadDelete: async () => {},
        isBlockedByUnsavedFiles: async () => false,
        isBlockedByUnsavedFilesSync: () => false,
        waitForChatDrafts: async () => {},
        areChatDraftsLoaded: () => true,
        collectLostTexts: () => ({ chatDrafts: 0, savedTerminals: 0, keptFiles: [] }),
        skipDeleteConfirmEnabled: () => true,
        isTargetStillCurrent: () => true,
        deleteGuardedFolder: async (_folderId, _hostId, threadDelete) => {
          capturedPreserveDrafts = threadDelete.preserveUnsentChatDrafts
          return threadDelete.stillValid()
        },
        persistSkipConfirm: () => {},
        notifyError: () => {}
      }
    })

    expect(prompted).toBe(false)
    expect(capturedPreserveDrafts).toBe(true)
  })
})

describe('standalone chat keyboard rename focus restoration', () => {
  it('requests row-button focus restoration only after Enter or Escape, never blur', () => {
    expect(shouldRestoreRowFocusAfterRename('enter')).toBe(true)
    expect(shouldRestoreRowFocusAfterRename('escape')).toBe(true)
    expect(shouldRestoreRowFocusAfterRename('blur')).toBe(false)
  })
})

describe('standalone chats keyboard shortcut target model', () => {
  it('publishes host-qualified standalone chat targets ahead of Workspaces in main window and omits them in popped-out or Threads modes', () => {
    const localChat = makeStandaloneChat({
      folderWorkspaceId: '91000000-0000-4000-8000-000000000001',
      hostId: 'local',
      title: 'Local chat'
    })
    const remoteChat = makeStandaloneChat({
      folderWorkspaceId: '92000000-0000-4000-8000-000000000001',
      hostId: REMOTE_HOST,
      title: 'Remote chat'
    })
    const opened: string[] = []
    const standaloneTargets = buildStandaloneChatShortcutTargets(
      [localChat, remoteChat],
      (chat) => {
        opened.push(`${chat.hostId}|${chat.workspaceKey}`)
        return Promise.resolve()
      }
    )

    setVisibleStandaloneChatShortcutTargets(standaloneTargets)
    setVisibleWorktreeShortcutTargets([{ id: 'wt-1', executionHostId: 'local' }])

    const combined = getVisibleWorktreeShortcutTargets()
    expect(combined.map((target) => [target.id, target.executionHostId])).toEqual([
      [localChat.workspaceKey, 'local'],
      [remoteChat.workspaceKey, REMOTE_HOST],
      ['wt-1', 'local']
    ])
    combined[1]?.open?.()
    expect(opened).toEqual([`${REMOTE_HOST}|${remoteChat.workspaceKey}`])

    // Collapsed Chats publishes [] -> Workspaces starts at index 0.
    setVisibleStandaloneChatShortcutTargets([])
    expect(getVisibleWorktreeShortcutTargets().map((target) => target.id)).toEqual(['wt-1'])

    // Unmounted Chats (popped-out window or Threads mode) clears standalone targets to null -> no duplicates.
    setVisibleStandaloneChatShortcutTargets(null)
    expect(getVisibleWorktreeShortcutTargets().map((target) => target.id)).toEqual(['wt-1'])

    // Unmounted sidebar fallback includes standalone chats only in main non-Threads, non-collapsed mode.
    expect(
      shouldIncludeUnmountedStandaloneChatShortcuts({
        popoutWindow: false,
        showingAgents: false,
        threadListOnly: false,
        threadsSectionShown: false,
        collapsed: false
      })
    ).toBe(true)
    expect(
      shouldIncludeUnmountedStandaloneChatShortcuts({
        popoutWindow: true,
        showingAgents: false,
        threadListOnly: false,
        threadsSectionShown: false,
        collapsed: false
      })
    ).toBe(false)
    expect(
      shouldIncludeUnmountedStandaloneChatShortcuts({
        popoutWindow: false,
        showingAgents: false,
        threadListOnly: true,
        threadsSectionShown: false,
        collapsed: false
      })
    ).toBe(false)
    expect(
      shouldIncludeUnmountedStandaloneChatShortcuts({
        popoutWindow: false,
        showingAgents: false,
        threadListOnly: false,
        threadsSectionShown: false,
        collapsed: true
      })
    ).toBe(false)
  })
})

describe('standalone chats visibility filters', () => {
  it('preserves hidePoppedOutWorkspaces and hideWorkspacesFromOtherDevices visibility filters', () => {
    const poppedOutFolder = makeFolderWorkspace({
      id: '60000000-0000-4000-8000-000000000001',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Popped out chat',
      folderPath: '/local/threads/60000000-0000-4000-8000-000000000001',
      executionHostId: 'local',
      lastActivityAt: 500
    })
    const localOwnedFolder = makeFolderWorkspace({
      id: '60000000-0000-4000-8000-000000000002',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Main window chat',
      folderPath: '/local/threads/60000000-0000-4000-8000-000000000002',
      executionHostId: 'local',
      lastActivityAt: 400
    })
    const thisDeviceRemote = makeFolderWorkspace({
      id: '60000000-0000-4000-8000-000000000003',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'This device remote chat',
      folderPath: '/remote/threads/60000000-0000-4000-8000-000000000003',
      executionHostId: REMOTE_HOST,
      creatorProvenance: { kind: 'paired-device', deviceId: 'device-this' },
      lastActivityAt: 300
    })
    const otherDeviceRemote = makeFolderWorkspace({
      id: '60000000-0000-4000-8000-000000000004',
      projectGroupId: THREAD_HOME_GROUP,
      name: 'Other device remote chat',
      folderPath: '/remote/threads/60000000-0000-4000-8000-000000000004',
      executionHostId: REMOTE_HOST,
      creatorProvenance: { kind: 'paired-device', deviceId: 'device-other' },
      lastActivityAt: 350
    })

    const poppedIdentity = workspaceIdentityOf('local', folderWorkspaceKey(poppedOutFolder.id))
    const ownership = buildWindowOwnershipLookup({
      claims: [
        {
          windowKey: 'win-2',
          windowNumber: 2,
          claims: [
            {
              kind: 'workspace',
              hostId: 'local',
              workspaceKey: folderWorkspaceKey(poppedOutFolder.id)
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [poppedIdentity]: 'win-2'
      }
    })
    const pairedDeviceIdsByEnvironment = new Map([['env-remote', 'device-this']])
    const folders = [poppedOutFolder, localOwnedFolder, thisDeviceRemote, otherDeviceRemote]

    const filtered = selectStandaloneSidebarChats({
      folders,
      unifiedTabsByWorktree: {},
      hidePoppedOutWorkspaces: true,
      windowOwnership: ownership,
      thisWindowKey: MAIN_WINDOW_KEY,
      hideWorkspacesFromOtherDevices: true,
      pairedDeviceIdsByEnvironment,
      untitledLabel: 'New chat'
    })
    expect(filtered.chats.map((chat) => chat.folderWorkspaceId)).toEqual([
      localOwnedFolder.id,
      thisDeviceRemote.id
    ])

    const unfiltered = selectStandaloneSidebarChats({
      folders,
      unifiedTabsByWorktree: {},
      hidePoppedOutWorkspaces: false,
      windowOwnership: ownership,
      thisWindowKey: MAIN_WINDOW_KEY,
      hideWorkspacesFromOtherDevices: false,
      pairedDeviceIdsByEnvironment,
      untitledLabel: 'New chat'
    })
    expect(unfiltered.chats.map((chat) => chat.folderWorkspaceId)).toEqual([
      poppedOutFolder.id,
      localOwnedFolder.id,
      otherDeviceRemote.id,
      thisDeviceRemote.id
    ])
  })
})
