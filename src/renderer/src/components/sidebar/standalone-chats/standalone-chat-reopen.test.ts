import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import {
  cancelPendingChatOpen,
  watchChatOpenIntent
} from '@/lib/agent-session/open/chat-open-intent'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { THREAD_HOME_GROUP_PREFIX } from '#shared/folder-workspaces/thread-home'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import type { SavedThread } from '../threads/thread-record'
import {
  abortPendingStandaloneChatOpen,
  createStandaloneChatOpenDeps,
  executeStandaloneChatOpen
} from './standalone-chat-open'
import type { StandaloneSidebarChat } from './standalone-sidebar-chats'

const {
  activateStructuredSpy,
  findThreadSessionSpy,
  launchAiVaultSessionSpy,
  resolveLaunchTargetSpy
} = vi.hoisted(() => ({
  activateStructuredSpy: vi.fn(),
  findThreadSessionSpy: vi.fn(),
  launchAiVaultSessionSpy: vi.fn(),
  resolveLaunchTargetSpy: vi.fn()
}))

vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: (...args: unknown[]) => activateStructuredSpy(...args)
}))

vi.mock('../threads/find-thread-session', () => ({
  findThreadSession: (...args: unknown[]) => findThreadSessionSpy(...args)
}))

vi.mock('@/lib/agent-session/resume/history/confirm-old-folder-resume', () => ({
  historySessionToStart: async (session: AiVaultSession) => session
}))

vi.mock('@/lib/agent-session/resume/history/ai-vault-session-resume-preparation', () => ({
  prepareAiVaultSessionForTerminalResume: async (session: AiVaultSession) => session,
  dropDeletedRemoteResumeCwd: async (session: AiVaultSession) => session
}))

vi.mock('@/lib/agent-session/resume/history/ai-vault-session-launch-feedback', () => ({
  resolveAiVaultSessionLaunchTargetOrNotify: (...args: unknown[]) => resolveLaunchTargetSpy(...args)
}))

vi.mock('@/lib/agent-session/resume/history/ai-vault-resume-command', () => ({
  buildAiVaultResumeStartupForWorktree: () => ({
    command: 'claude --resume',
    cwd: '/local/threads/f1'
  })
}))

vi.mock('@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal', () => ({
  launchAiVaultSessionAndReveal: (...args: unknown[]) => launchAiVaultSessionSpy(...args)
}))

vi.mock('@/lib/workspace/ownership/resolve-owner', () => ({
  resolveOwner: () => ({
    kind: 'resolved',
    owner: { endpoint: { kind: 'local' }, at: 'local' }
  })
}))

const identityTranslate: Translate = (_key, defaultValue) => defaultValue ?? ''
const confirmAlways: ConfirmationDialogContextValue = async () => true

function makeVaultSession(
  id: string,
  folderWorkspaceId: string,
  providerId: string
): AiVaultSession {
  return {
    id,
    executionHostId: 'local',
    agent: 'claude',
    sessionId: providerId,
    title: 'Terminal agent chat',
    cwd: `/local/threads/${folderWorkspaceId}`,
    branch: null,
    model: null,
    filePath: `/local/threads/${folderWorkspaceId}/${id}.jsonl`,
    codexHome: null,
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:05:00.000Z',
    modifiedAt: '2026-05-01T00:05:00.000Z',
    messageCount: 2,
    totalTokens: 100,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: `claude --resume ${providerId}`
  }
}

function makeClosedStandaloneChat(
  folderWorkspaceId: string,
  reopenableThread: SavedThread,
  overrides: Partial<StandaloneSidebarChat> = {}
): StandaloneSidebarChat {
  const workspaceKey = folderWorkspaceKey(folderWorkspaceId)
  return {
    key: `local|${workspaceKey}`,
    kind: 'folder',
    hostId: 'local',
    folderWorkspaceId,
    workspaceKey,
    tabId: null,
    sessionId: null,
    paneKey: null,
    title: 'Saved chat',
    agentType: reopenableThread.agent,
    status: 'idle',
    unread: false,
    isOpen: false,
    isActive: false,
    isPinned: false,
    isArchived: false,
    lastActivityAt: 500,
    updatedAt: 500,
    createdAt: 100,
    reopenableThread,
    ...overrides
  }
}

describe('standalone chat reopen with real watchChatOpenIntent and real reopenThread', () => {
  const folderId = '98000000-0000-4000-8000-000000000001'
  const workspaceKey = folderWorkspaceKey(folderId)

  beforeEach(() => {
    activateStructuredSpy.mockReset()
    activateStructuredSpy.mockResolvedValue(true)
    findThreadSessionSpy.mockReset()
    launchAiVaultSessionSpy.mockReset()
    launchAiVaultSessionSpy.mockResolvedValue(true)
    resolveLaunchTargetSpy.mockReset()
    resolveLaunchTargetSpy.mockReturnValue({ worktreeId: workspaceKey })

    const folder = makeFolderWorkspace({
      id: folderId,
      projectGroupId: `${THREAD_HOME_GROUP_PREFIX}local`,
      name: 'Saved chat',
      folderPath: `/local/threads/${folderId}`
    })
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-current',
      activeWorkspaceKey: worktreeWorkspaceKey('wt-current'),
      activeWorkspaceExecutionHostId: 'local',
      folderWorkspaces: [folder],
      getKnownWorktreeById: (id) =>
        id === workspaceKey
          ? {
              id: workspaceKey,
              repoId: 'folder-repo',
              hostId: 'local',
              path: folder.folderPath,
              head: '',
              branch: '',
              isBare: false,
              isMainWorktree: false,
              displayName: folder.name,
              comment: '',
              linkedIssue: null,
              linkedPR: null,
              linkedLinearIssue: null,
              isArchived: false,
              isUnread: false,
              isPinned: false,
              sortOrder: 0,
              lastActivityAt: 500
            }
          : undefined
    })
  })

  afterEach(() => {
    abortPendingStandaloneChatOpen()
    cancelPendingChatOpen()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('reopens a closed structured standalone chat through real watchChatOpenIntent without self-aborting', async () => {
    const saved: SavedThread = {
      key: `structured-${folderId}`,
      host: 'local',
      workspace: workspaceKey,
      agent: 'claude',
      title: 'Structured chat',
      at: 600,
      chat: 'structured-session-1',
      provider: null,
      pane: ''
    }
    const chat = makeClosedStandaloneChat(folderId, saved)
    const errors: string[] = []
    let capturedSession: unknown = null
    let capturedCurrentResult: boolean | undefined
    activateStructuredSpy.mockImplementationOnce(
      async (session: unknown, options?: { current?: () => boolean }) => {
        capturedSession = session
        capturedCurrentResult = options?.current?.()
        return true
      }
    )
    const deps = {
      ...createStandaloneChatOpenDeps(),
      isOwnerStale: () => () => false,
      notifyError: (message: string) => errors.push(message)
    }

    await executeStandaloneChatOpen({
      chat,
      onOpenChat: () => {},
      confirm: confirmAlways,
      t: identityTranslate,
      deps
    })

    expect(errors).toEqual([])
    expect(activateStructuredSpy).toHaveBeenCalledTimes(1)
    expect(capturedSession).toEqual({
      structuredSession: { sessionId: 'structured-session-1', workspaceId: workspaceKey },
      executionHostId: 'local'
    })
    expect(capturedCurrentResult).toBe(true)
  })

  it('reopens a closed provider-only terminal-agent chat through real watchChatOpenIntent without self-aborting', async () => {
    const saved: SavedThread = {
      key: `provider-${folderId}`,
      host: 'local',
      workspace: workspaceKey,
      agent: 'claude',
      title: 'Terminal agent chat',
      at: 650,
      chat: null,
      provider: 'claude-cli-session-1',
      pane: 'tab-1:leaf-1'
    }
    const vaultSession = makeVaultSession('vault-session-1', folderId, 'claude-cli-session-1')
    findThreadSessionSpy.mockImplementation(
      async (
        _row: SavedThread,
        _agent: string,
        _provider: string,
        _cwd: string,
        _search: boolean,
        _signal: AbortSignal,
        superseded: () => boolean
      ) => (superseded() ? null : vaultSession)
    )
    let launchCurrentResult: boolean | null = null
    launchAiVaultSessionSpy.mockImplementation(
      async (_launchArgs: unknown, _extra: unknown, current: () => boolean) => {
        launchCurrentResult = current()
        return true
      }
    )

    const chat = makeClosedStandaloneChat(folderId, saved)
    const errors: string[] = []
    const deps = {
      ...createStandaloneChatOpenDeps(),
      isOwnerStale: () => () => false,
      notifyError: (message: string) => errors.push(message)
    }

    await executeStandaloneChatOpen({
      chat,
      onOpenChat: () => {},
      confirm: confirmAlways,
      t: identityTranslate,
      deps
    })

    expect(errors).toEqual([])
    expect(findThreadSessionSpy).toHaveBeenCalledTimes(1)
    expect(launchAiVaultSessionSpy).toHaveBeenCalledTimes(1)
    expect(launchCurrentResult).toBe(true)
  })

  it('still cancels when real navigation happens during unarchive or inside delegated reopen, and reports real errors', async () => {
    const saved: SavedThread = {
      key: `provider-${folderId}`,
      host: 'local',
      workspace: workspaceKey,
      agent: 'claude',
      title: 'Archived terminal chat',
      at: 700,
      chat: null,
      provider: 'claude-cli-session-2',
      pane: 'tab-2:leaf-1'
    }

    // 1. User starts another chat open intent during unarchive -> aborts before reopenThread.
    let resolveUnarchive: ((ok: boolean) => void) | undefined
    const archivedChat = makeClosedStandaloneChat(folderId, saved, { isArchived: true })
    const errorsDuringUnarchive: string[] = []
    const unarchivePromise = executeStandaloneChatOpen({
      chat: archivedChat,
      onOpenChat: () => {},
      confirm: confirmAlways,
      t: identityTranslate,
      deps: {
        ...createStandaloneChatOpenDeps(),
        isOwnerStale: () => () => false,
        unarchiveFolder: () =>
          new Promise<boolean>((resolve) => {
            resolveUnarchive = resolve
          }),
        notifyError: (message: string) => errorsDuringUnarchive.push(message)
      }
    })
    const competingIntent = watchChatOpenIntent()
    resolveUnarchive?.(true)
    await unarchivePromise
    competingIntent.stop()

    expect(findThreadSessionSpy).not.toHaveBeenCalled()
    expect(errorsDuringUnarchive).toEqual([])

    // 2. Real navigation inside delegated reopen (while findThreadSession awaits) cancels launch.
    let resolveSearch: ((value: AiVaultSession | null) => void) | undefined
    findThreadSessionSpy.mockImplementationOnce(
      () =>
        new Promise<AiVaultSession | null>((resolve) => {
          resolveSearch = resolve
        })
    )
    const chat = makeClosedStandaloneChat(folderId, saved)
    const errorsDuringReopen: string[] = []
    const reopenPromise = executeStandaloneChatOpen({
      chat,
      onOpenChat: () => {},
      confirm: confirmAlways,
      t: identityTranslate,
      deps: {
        ...createStandaloneChatOpenDeps(),
        isOwnerStale: () => () => false,
        notifyError: (message: string) => errorsDuringReopen.push(message)
      }
    })
    await vi.waitFor(() => {
      expect(resolveSearch).toBeDefined()
    })
    cancelPendingChatOpen()
    resolveSearch?.(makeVaultSession('vault-session-2', folderId, 'claude-cli-session-2'))
    await reopenPromise

    expect(launchAiVaultSessionSpy).not.toHaveBeenCalled()
    expect(errorsDuringReopen).toEqual([])

    // 3. Genuine reopen failure (missing session) after handoff still notifies error.
    findThreadSessionSpy.mockResolvedValueOnce(undefined)
    const realErrors: string[] = []
    await executeStandaloneChatOpen({
      chat,
      onOpenChat: () => {},
      confirm: confirmAlways,
      t: identityTranslate,
      deps: {
        ...createStandaloneChatOpenDeps(),
        isOwnerStale: () => () => false,
        notifyError: (message: string) => realErrors.push(message)
      }
    })

    expect(realErrors).toEqual(['This conversation is unavailable in Session History.'])

    // 4. Rapid supersession by opening another chat (aborting controller) during delegated reopen aborts cleanly.
    let resolveSupersededSearch: ((value: AiVaultSession | null) => void) | undefined
    findThreadSessionSpy.mockImplementationOnce(
      () =>
        new Promise<AiVaultSession | null>((resolve) => {
          resolveSupersededSearch = resolve
        })
    )
    const supersededErrors: string[] = []
    const firstReopen = executeStandaloneChatOpen({
      chat,
      onOpenChat: () => {},
      confirm: confirmAlways,
      t: identityTranslate,
      deps: {
        ...createStandaloneChatOpenDeps(),
        isOwnerStale: () => () => false,
        notifyError: (message: string) => supersededErrors.push(message)
      }
    })
    await vi.waitFor(() => {
      expect(resolveSupersededSearch).toBeDefined()
    })
    // Opening a second chat immediately aborts the shared open controller.
    abortPendingStandaloneChatOpen()
    resolveSupersededSearch?.(makeVaultSession('vault-session-3', folderId, 'claude-cli-session-2'))
    await firstReopen
    expect(launchAiVaultSessionSpy).not.toHaveBeenCalled()
    expect(supersededErrors).toEqual([])
  })
})
