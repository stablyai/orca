import { describe, expect, it, vi } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { THREAD_HOME_GROUP_PREFIX } from '#shared/folder-workspaces/thread-home'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'
import type { SavedThread } from '../threads/thread-record'
import type { BotsKeyboardCycleEntry } from '../worktree-list/navigation/bots-keyboard-cycle-entries'
import { resolveCycledSidebarStop } from '../worktree-list/navigation/sidebar-section-keyboard-cycle'
import type { StandaloneChatKeyboardCycleEntry } from '../worktree-list/navigation/standalone-chats-keyboard-cycle-entries'
import { openStandaloneChatFromShortcut } from './standalone-chat-shortcuts'
import {
  loadStandaloneProfileSavedThreads,
  readStandaloneSavedThreadsForProfile
} from './standalone-saved-threads'
import type { StandaloneSidebarChat } from './standalone-sidebar-chats'

const REMOTE_HOST: ExecutionHostId = 'runtime:env-remote'
const identityTranslate: Translate = (_key, defaultValue) => defaultValue ?? ''

function makeWorktreeRow(id: string, hostId: ExecutionHostId = 'local'): HostSectionRow {
  const worktree: Worktree = {
    id,
    repoId: 'repo-1',
    hostId,
    path: `/work/${id}`,
    head: 'abc123',
    branch: `refs/heads/${id}`,
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100
  }
  return {
    type: 'item',
    rowKey: `row-${hostId}-${id}`,
    sectionKey: 'all',
    worktree,
    repo: undefined,
    depth: 0,
    groupDepth: 0,
    isLastLineageChild: false,
    lineageChildCount: 0
  }
}

function makeStandaloneChat(overrides: Partial<StandaloneSidebarChat> = {}): StandaloneSidebarChat {
  const folderWorkspaceId = overrides.folderWorkspaceId ?? '95000000-0000-4000-8000-000000000001'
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
    title: overrides.title ?? 'CLI standalone chat',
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

describe('mounted Previous/Next workspace cycle with standalone Chats', () => {
  it('steps cleanly across Bots, standalone Chats, and Projects in screen order in both directions', () => {
    const botEntry: BotsKeyboardCycleEntry = {
      entryKey: 'bot-1',
      worktreeId: 'folder:bot-home-1',
      executionHostId: 'local',
      open: () => true
    }
    const chatLocal: StandaloneChatKeyboardCycleEntry = {
      entryKey: 'local|folder:chat-1',
      worktreeId: 'folder:chat-1',
      executionHostId: 'local',
      isActive: false,
      open: () => {}
    }
    const chatRemote: StandaloneChatKeyboardCycleEntry = {
      entryKey: `${REMOTE_HOST}|folder:chat-2`,
      worktreeId: 'folder:chat-2',
      executionHostId: REMOTE_HOST,
      isActive: false,
      open: () => {}
    }
    const projectRow = makeWorktreeRow('wt-1')

    // Forward from last Bot -> first standalone Chat.
    const botToChat = resolveCycledSidebarStop({
      rows: [projectRow],
      pinnedDisplayPolicy: 'single-location',
      activeWorktreeId: botEntry.worktreeId,
      activeWorkspaceExecutionHostId: 'local',
      lastActiveWorkspace: null,
      navHistory: [],
      navHistoryIndex: -1,
      direction: 'down',
      botsEntries: [botEntry],
      standaloneChatEntries: [chatLocal, chatRemote],
      botsFirst: true,
      projectsShown: true
    })
    expect(botToChat).toEqual({ section: 'standalone-chats', entry: chatLocal })

    // Forward from last standalone Chat -> first Project.
    const chatToProject = resolveCycledSidebarStop({
      rows: [projectRow],
      pinnedDisplayPolicy: 'single-location',
      activeWorktreeId: chatRemote.worktreeId,
      activeWorkspaceExecutionHostId: REMOTE_HOST,
      lastActiveWorkspace: null,
      navHistory: [],
      navHistoryIndex: -1,
      direction: 'down',
      botsEntries: [botEntry],
      standaloneChatEntries: [chatLocal, chatRemote],
      botsFirst: true,
      projectsShown: true
    })
    expect(chatToProject?.section).toBe('projects')

    // Backward from first Project -> last standalone Chat.
    const projectToChat = resolveCycledSidebarStop({
      rows: [projectRow],
      pinnedDisplayPolicy: 'single-location',
      activeWorktreeId: 'wt-1',
      activeWorkspaceExecutionHostId: 'local',
      lastActiveWorkspace: null,
      navHistory: [],
      navHistoryIndex: -1,
      direction: 'up',
      botsEntries: [botEntry],
      standaloneChatEntries: [chatLocal, chatRemote],
      botsFirst: true,
      projectsShown: true
    })
    expect(projectToChat).toEqual({ section: 'standalone-chats', entry: chatRemote })

    // Shared-home tabs sharing one workspace ID still advance across sibling tabs.
    const sharedHomeA: StandaloneChatKeyboardCycleEntry = {
      entryKey: 'local|folder:home|sess-a',
      worktreeId: 'folder:home',
      executionHostId: 'local',
      isActive: true,
      open: () => {}
    }
    const sharedHomeB: StandaloneChatKeyboardCycleEntry = {
      entryKey: 'local|folder:home|sess-b',
      worktreeId: 'folder:home',
      executionHostId: 'local',
      isActive: false,
      open: () => {}
    }
    const sharedStep = resolveCycledSidebarStop({
      rows: [],
      pinnedDisplayPolicy: 'single-location',
      activeWorktreeId: 'folder:home',
      activeWorkspaceExecutionHostId: 'local',
      lastActiveWorkspace: null,
      navHistory: [],
      navHistoryIndex: -1,
      direction: 'down',
      botsEntries: [],
      standaloneChatEntries: [sharedHomeA, sharedHomeB],
      botsFirst: false,
      projectsShown: false
    })
    expect(sharedStep).toEqual({ section: 'standalone-chats', entry: sharedHomeB })
  })
})

describe('unmounted shortcut reopen for provider-only terminal-agent chats and Classic profile history', () => {
  it('resumes a closed provider-only terminal-agent chat via reopenThread instead of only activating the folder', async () => {
    const folderId = '96000000-0000-4000-8000-000000000001'
    const workspaceKey = folderWorkspaceKey(folderId)
    const providerSaved: SavedThread = {
      key: `provider-${folderId}`,
      host: REMOTE_HOST,
      workspace: workspaceKey,
      agent: 'claude',
      title: 'Terminal Claude session',
      at: 700,
      chat: null,
      provider: 'claude-cli-session-42',
      pane: 'tab-1:leaf-1'
    }
    const closedTerminalChat = makeStandaloneChat({
      folderWorkspaceId: folderId,
      hostId: REMOTE_HOST,
      workspaceKey,
      isOpen: false,
      reopenableThread: providerSaved
    })
    const calls: string[] = []
    let reopenedRecord: SavedThread | null = null
    const confirm = vi.fn(async () => true)

    await openStandaloneChatFromShortcut({
      chat: closedTerminalChat,
      onOpenChat: () => calls.push('onOpenChat'),
      confirm,
      t: identityTranslate,
      deps: {
        unarchiveFolder: async () => true,
        activateFolder: () => {
          calls.push('activateFolder')
          return { opened: true }
        },
        activateTab: () => calls.push('activateTab'),
        acknowledgeUnread: () => {},
        isOwnerStale: () => () => false,
        watchNavigationIntent: () => ({ moved: () => false, stop: () => {} }),
        cancelPendingBotOpen: () => calls.push('cancelPendingBotOpen'),
        reopenSavedThread: async (saved, _cancelled, _signal, passedConfirm) => {
          reopenedRecord = saved
          calls.push(`reopen:${saved.provider}:${String(passedConfirm === confirm)}`)
        },
        notifyError: (message) => calls.push(`error:${message}`),
        beginOpenController: () => new AbortController(),
        clearOpenController: () => {}
      }
    })

    expect(reopenedRecord).toEqual(providerSaved)
    expect(calls).toEqual([
      'onOpenChat',
      'cancelPendingBotOpen',
      'reopen:claude-cli-session-42:true'
    ])
  })

  it('refuses stale host owners and cancels superseded in-flight reopen across rapid unmounted shortcuts', async () => {
    const folderA = '96100000-0000-4000-8000-000000000001'
    const folderB = '96200000-0000-4000-8000-000000000002'
    const savedA: SavedThread = {
      key: `provider-${folderA}`,
      host: REMOTE_HOST,
      workspace: folderWorkspaceKey(folderA),
      agent: 'claude',
      title: 'Remote CLI A',
      at: 600,
      chat: null,
      provider: 'claude-a',
      pane: 'tab-a:leaf-1'
    }
    const savedB: SavedThread = {
      key: `provider-${folderB}`,
      host: 'local',
      workspace: folderWorkspaceKey(folderB),
      agent: 'codex',
      title: 'Local CLI B',
      at: 700,
      chat: null,
      provider: 'codex-b',
      pane: 'tab-b:leaf-1'
    }
    const chatA = makeStandaloneChat({
      folderWorkspaceId: folderA,
      hostId: REMOTE_HOST,
      isOpen: false,
      reopenableThread: savedA
    })
    const chatB = makeStandaloneChat({
      folderWorkspaceId: folderB,
      hostId: 'local',
      isOpen: false,
      reopenableThread: savedB
    })

    // Stale host owner refuses reopen and notifies error.
    const staleCalls: string[] = []
    await openStandaloneChatFromShortcut({
      chat: chatA,
      onOpenChat: () => {},
      confirm: vi.fn(async () => true),
      t: identityTranslate,
      deps: {
        unarchiveFolder: async () => true,
        activateFolder: () => ({ opened: true }),
        activateTab: () => {},
        acknowledgeUnread: () => {},
        isOwnerStale: () => () => true,
        watchNavigationIntent: () => ({ moved: () => false, stop: () => {} }),
        cancelPendingBotOpen: () => staleCalls.push('cancelPendingBotOpen'),
        reopenSavedThread: async () => {
          staleCalls.push('reopen')
        },
        notifyError: (message) => staleCalls.push(`error:${message}`),
        beginOpenController: () => new AbortController(),
        clearOpenController: () => {}
      }
    })
    expect(staleCalls).toEqual(['error:Wait for Orca to verify this host, then try again.'])

    // Rapid second shortcut aborts the first in-flight reopen controller.
    let activeController: AbortController | null = null
    let resolveReopenA: (() => void) | undefined
    let firstAborted = false
    const reopenEvents: string[] = []
    const sharedDeps = {
      unarchiveFolder: async () => true,
      activateFolder: () => ({ opened: true as const }),
      activateTab: () => {},
      acknowledgeUnread: () => {},
      isOwnerStale: () => () => false,
      watchNavigationIntent: () => ({ moved: () => false, stop: () => {} }),
      cancelPendingBotOpen: () => {},
      reopenSavedThread: async (saved: SavedThread, cancelled: () => boolean) => {
        reopenEvents.push(`start:${saved.provider}`)
        if (saved.provider === 'claude-a') {
          await new Promise<void>((resolve) => {
            resolveReopenA = resolve
          })
          firstAborted = cancelled()
        }
        reopenEvents.push(`end:${saved.provider}:${String(cancelled())}`)
      },
      notifyError: (message: string) => reopenEvents.push(`error:${message}`),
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

    const first = openStandaloneChatFromShortcut({
      chat: chatA,
      onOpenChat: () => {},
      confirm: vi.fn(async () => true),
      t: identityTranslate,
      deps: sharedDeps
    })
    await openStandaloneChatFromShortcut({
      chat: chatB,
      onOpenChat: () => {},
      confirm: vi.fn(async () => true),
      t: identityTranslate,
      deps: sharedDeps
    })
    resolveReopenA?.()
    await first

    expect(firstAborted).toBe(true)
    expect(reopenEvents).toEqual([
      'start:claude-a',
      'start:codex-b',
      'end:codex-b:false',
      'end:claude-a:true'
    ])
  })

  it('preserves Classic profile saved-history lookup after sidebar unmount without leaking across profiles', async () => {
    const folder = makeFolderWorkspace({
      id: '97000000-0000-4000-8000-000000000001',
      projectGroupId: `${THREAD_HOME_GROUP_PREFIX}local`,
      name: 'Classic saved chat',
      folderPath: '/local/threads/97000000-0000-4000-8000-000000000001'
    })
    const workspaceKey = folderWorkspaceKey(folder.id)
    const savedProfileA: SavedThread = {
      key: `classic-saved-${folder.id}`,
      host: 'local',
      workspace: workspaceKey,
      agent: 'codex',
      title: 'Classic saved chat',
      at: 800,
      chat: null,
      provider: 'codex-provider-99',
      pane: 'tab-9:leaf-1'
    }

    await loadStandaloneProfileSavedThreads('profile-classic-a', async () => [savedProfileA])

    const resolvedA = readStandaloneSavedThreadsForProfile('profile-classic-a')
    expect(resolvedA.get(`local|${workspaceKey}`)).toEqual(savedProfileA)

    const resolvedB = readStandaloneSavedThreadsForProfile('profile-classic-b')
    expect(resolvedB.size).toBe(0)
    expect(readStandaloneSavedThreadsForProfile(null).size).toBe(0)
  })
})
