import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { composeWorktreeId, FOLDER_WORKSPACE_INSTANCE_SEPARATOR } from '#shared/worktree/id'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '#shared/workspace-cleanup/workspace-cleanup-evaluation'
import { seedRecordedWslMove } from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  pinRemovedFolderTaskChatLaunchDirectories,
  resolveAgentSessionLaunchDirectory
} from '../../../runtime/agent-session/launch/agent-session-launch-directory'
import { resolvePlainFolderTaskRootPath } from '../../../runtime/workspaces/task-folder/plain-folder-task-folder-plan'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { withCatalogReads } from '../../../runtime/construction/test-context/catalog-reads-fixture'
import { JournalIndeterminateWriteError } from '../../../native-chat/agent-session-journal/sql-writer/journal-sql-owner-worker'
import { ChatHistorySweepSchedule } from './chat-history-sweep-schedule'
import {
  deleteChatHistoryOfDeletedWorkspaces,
  sweepDeletedWorkspaceChatHistory
} from './deleted-workspace-chat-history'
import { OldOrcaChats } from './old-orca-chats'

const host = vi.hoisted(() => ({
  deps: {
    store: {
      readOnly: false,
      listRecords: vi.fn<() => AgentSessionRecord[]>(() => []),
      pinLaunchDirectory: vi.fn<(sessionId: string, launchDirectory: string) => Promise<void>>(
        async () => {}
      ),
      chatBytes: vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, 1024]))),
      forgetIdleChat: vi.fn(
        async (_forget: unknown, should: () => Promise<boolean>, starting?: () => void) => {
          const deleted = await should()
          if (deleted) {
            starting?.()
          }
          return deleted
        }
      )
    }
  },
  serialize: (_sessionId: string, work: () => Promise<boolean>) => work(),
  hasSession: () => false,
  tabs: { isSessionTabVisible: () => false },
  mutations: { removeStatus: vi.fn() }
}))
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => host
}))

vi.mock('../../../codex/history/cleanup/codex-archived-rollout-discovery', () => ({
  createHostChatHistorySessionLister: () => async () => {
    throw new Error('A selected Orca chat sweep must never list transcripts')
  }
}))

let root = ''
afterEach(() => {
  vi.restoreAllMocks()
  host.deps.store.listRecords.mockReturnValue([])
  void (root && rmSync(root, { recursive: true, force: true }))
  root = ''
})

function selectedChatsFixture() {
  root = mkdtempSync(join(tmpdir(), 'orca-selected-chats-'))
  const workspaceDir = join(root, 'workspaces')
  const repo = { id: 'demo', path: join(root, 'demo'), kind: 'git' }
  const parent = join(workspaceDir, 'demo')
  mkdirSync(join(parent, 'live'), { recursive: true })
  let listed: { folderPath: string }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real folder proof uses this subset of the catalog.
  const store = withCatalogReads({
    getRepos: () => [repo],
    getFolderWorkspaces: () => listed,
    getAllWorktreeMeta: () => ({}),
    getAllWorktreeMetaForHost: () => ({}),
    getSettings: () => ({
      workspaceDir,
      nestWorkspaces: true,
      deleteOrcaChatsWithWorkspace: true,
      deleteAgentTranscriptsWithWorkspace: true
    })
  }) as unknown as RuntimeStore
  const now = Date.parse('2026-06-01T12:00:00.000Z')
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const oldAt = now - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
  host.deps.store.listRecords.mockReturnValue(
    ['gone-a', 'gone-b', 'live'].map((name) => {
      const path = join(parent, name)
      const chat = folderChat(name, composeWorktreeId(repo.id, path), path, oldAt)
      return { ...chat, location: { ...chat.location, workspaceKind: 'git-worktree' } }
    })
  )
  return {
    store,
    signal: new AbortController().signal,
    breakListing() {
      const loop = join(root, 'loop')
      symlinkSync(loop, loop, 'junction')
      listed = [{ folderPath: loop }]
    }
  }
}

it('deletes only previewed chats whose workspace is gone, and refuses an unprovable catalog', async () => {
  const { store, signal, breakListing } = selectedChatsFixture()
  const ids = new Set(['gone-b', 'live'])
  const committed: string[] = []
  const options = {
    orcaChatDeletion: {
      started: () => {},
      settled: (id: string, deleted: boolean | null) => {
        if (deleted) {
          committed.push(id)
        }
      }
    }
  }
  const result = await deleteChatHistoryOfDeletedWorkspaces(store, signal, ids, options)
  expect(result.orcaChats.deleted).toBe(1)
  expect(committed).toEqual(['gone-b'])
  breakListing()
  const unchecked = await deleteChatHistoryOfDeletedWorkspaces(store, signal, ids, options)
  expect(unchecked.notScanned).toBe(true)
  expect(committed).toEqual(['gone-b'])
})

it('keeps the chats of a moved project whose folder name a local project shares', async () => {
  const { store, signal } = selectedChatsFixture()
  host.deps.store.listRecords.mockReturnValue(
    host.deps.store.listRecords().map((chat) => ({
      ...chat,
      location: {
        ...chat.location,
        workspaceId: chat.location.workspaceId.replace('demo::', 'moved-1::')
      }
    }))
  )
  const { cleanup } = await seedRecordedWslMove({
    kind: 'repo',
    id: 'moved-1',
    displayName: 'demo',
    path: 'Z:\\demo',
    distro: 'Ubuntu'
  })
  const ids = new Set(['gone-a', 'gone-b'])
  const result = await deleteChatHistoryOfDeletedWorkspaces(store, signal, ids)
  cleanup()
  expect(result.notScanned).toBeUndefined()
  expect(result.orcaChats.deleted).toBe(0)
})

it('reports uncertainty when the journal writer stops after accepting a delete', async () => {
  const { store, signal } = selectedChatsFixture()
  const chat = host.deps.store.listRecords()[0]
  const picked = new Map([[chat.sessionId, { bytes: 1024, lastUsedAt: chat.updatedAt }]])
  host.deps.store.forgetIdleChat.mockImplementationOnce(async (_forget, should, started) => {
    if (await should()) {
      started?.()
      throw new JournalIndeterminateWriteError('writer exited before acknowledgement')
    }
    return false
  })
  const schedule = new ChatHistorySweepSchedule(store, signal)
  await expect(
    schedule.deleteOrcaChats(picked, Date.now() + 600_000, async () => {})
  ).resolves.toEqual({
    status: 'reply-unknown'
  })
})

it('rejects a preview after its expiresAt deadline passes', async () => {
  const { store, signal } = selectedChatsFixture()
  const readSettings = store.getSettings
  store.getSettings = () => ({ ...readSettings(), deleteOrcaChatsWithWorkspace: false })
  const oldChats = new OldOrcaChats(store, signal, new ChatHistorySweepSchedule(store, signal))
  const preview = await oldChats.preview()
  expect(preview).not.toBeNull()
  vi.spyOn(Date, 'now').mockReturnValue(preview!.expiresAt)
  await expect(oldChats.delete(preview!.previewId, preview!.expiresAt + 60_000)).resolves.toEqual({
    status: 'expired'
  })
})

const folderChat = (
  sessionId: string,
  workspaceId: string,
  launchDirectory: string,
  createdAt: number
): AgentSessionRecord =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test fixture with the fields nativeChatWorkspaceFolder reads.
  ({
    sessionId,
    provider: 'claude',
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId,
      workspaceKind: 'folder'
    },
    launchDirectory,
    lease: { claimStatus: 'released', unreconciled: false, handoffStage: null },
    createdAt,
    updatedAt: createdAt
  }) as unknown as AgentSessionRecord

it('sweeps deleted-bot native chats and transcripts while keeping live bots, kept folders, recent chats, and user folders', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-deleted-bot-chats-'))
  const botsRoot = join(root, 'bots')
  const [deletedBotHome, liveBotHome, pendingBotHome, keptFolderBotHome] = [
    'deleted-bot',
    'live-bot',
    'pending-bot',
    'kept-folder-bot'
  ].map((name) => join(botsRoot, name))
  const deletedUserFolder = join(root, 'projects', 'deleted-user-folder')
  mkdirSync(keptFolderBotHome, { recursive: true })
  mkdirSync(join(root, 'projects'), { recursive: true })

  const now = Date.parse('2026-06-01T12:00:00.000Z')
  const oldAt = now - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
  const recentAt = now - WORKSPACE_CLEANUP_RULE_GRACE_MS + 60_000
  const writeTranscript = (name: string, cwd: string) => {
    const file = join(root, name)
    writeFileSync(file, `${JSON.stringify({ cwd })}\n`)
    utimesSync(file, new Date(oldAt), new Date(oldAt))
    return file
  }
  const claudeTranscript = writeTranscript('deleted-bot-transcript.jsonl', deletedBotHome)
  const userTranscript = writeTranscript('user-folder-transcript.jsonl', deletedUserFolder)
  const liveBot = { id: 'bot-live', hostId: LOCAL_EXECUTION_HOST_ID, folder: 'live-bot' }
  const pendingBot = { id: 'bot-pending', hostId: LOCAL_EXECUTION_HOST_ID, folder: 'pending-bot' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double with the catalog methods the sweep reads.
  const store = {
    getSettings: () => ({ workspaceDir: join(root, 'workspaces'), nestWorkspaces: true }),
    getRepos: () => [],
    getFolderWorkspaces: () => [{ id: 'fw-live', folderPath: liveBotHome }],
    getBots: () => [liveBot],
    getBotsIncludingPending: () => [liveBot, pendingBot],
    getBotsWithHome: () => [liveBot, pendingBot],
    getAllWorktreeMeta: () => ({}),
    getAllWorktreeMetaForHost: () => ({})
  } as unknown as RuntimeStore

  const forgotten: string[] = []
  const deletedTranscripts: string[] = []
  const scopePathsSeen: string[] = []
  const modifiedAt = new Date(oldAt).toISOString()
  const collect =
    <T>(out: string[], idOf: (item: T) => string) =>
    async (items: T[], allow: (item: T) => Promise<boolean>) => {
      for (const item of items) {
        if (await allow(item)) {
          out.push(idOf(item))
        }
      }
      return { deleted: out.length, failed: 0, freedBytes: 0 }
    }
  const session = (filePath: string, cwd: string) =>
    ({
      agent: 'claude',
      filePath,
      cwd,
      modifiedAt,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }) as const
  const swept = await sweepDeletedWorkspaceChatHistory({
    store,
    now,
    botsRoot,
    listNativeChats: () => [
      folderChat('deleted-bot-old', 'folder:fw-deleted', deletedBotHome, oldAt),
      folderChat('deleted-bot-recent', 'folder:fw-deleted', deletedBotHome, recentAt),
      folderChat('live-bot-old', 'folder:fw-live', liveBotHome, oldAt),
      folderChat('pending-bot-old', 'folder:fw-pending', pendingBotHome, oldAt),
      folderChat('kept-folder-old', 'folder:fw-kept', keptFolderBotHome, oldAt),
      folderChat('user-folder-old', 'folder:fw-user', deletedUserFolder, oldAt)
    ],
    forgetNativeChats: collect(forgotten, (chat) => chat.sessionId),
    listSessions: async (scopePaths) => {
      scopePathsSeen.push(...scopePaths)
      return [session(claudeTranscript, deletedBotHome), session(userTranscript, deletedUserFolder)]
    },
    deleteSessions: collect(deletedTranscripts, (target) => target.filePath),
    isEnabled: () => true,
    isOrcaChatsEnabled: () => true
  })

  expect([
    scopePathsSeen.includes(botsRoot),
    swept.orcaChats.deleted,
    swept.transcripts.deleted
  ]).toEqual([true, 1, 1])
  expect(forgotten).toEqual(['deleted-bot-old'])
  expect(deletedTranscripts).toEqual([claudeTranscript])
})

it('sweeps deleted multi-repo folder project chats and transcripts while protecting live, archived, root, and WSL-moved workspaces', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-folder-project-chats-'))
  const workspaceDir = join(root, 'workspaces')
  const projectPath = join(root, 'code', 'multi-repo')
  const parent = join(workspaceDir, 'multi-repo')
  mkdirSync(projectPath, { recursive: true })
  const repo = {
    id: 'folder-proj',
    path: projectPath,
    displayName: 'multi-repo',
    badgeColor: '#000000',
    addedAt: 0,
    kind: 'folder' as const
  }
  const createTask = (requestedName: string, fallbackId: string) =>
    resolvePlainFolderTaskRootPath({
      repo,
      settings: { workspaceDir, nestWorkspaces: true, branchPrefix: 'none' },
      requestedName,
      fallbackId
    }).then((plan) => plan.taskRootPath)
  const deletedTask = await createTask('deleted-task', '00000001')
  const archivedTask = await createTask('archived-task', '00000002')
  const liveTask = await createTask('live-task', '00000003')
  const movedTask = await createTask('moved-task', '00000004')
  const deletedTaskMember = join(deletedTask, 'api')
  rmSync(deletedTask, { recursive: true, force: true })
  rmSync(archivedTask, { recursive: true, force: true })
  rmSync(movedTask, { recursive: true, force: true })

  const now = Date.parse('2026-06-01T12:00:00.000Z')
  const oldAt = now - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
  const recentAt = now - WORKSPACE_CLEANUP_RULE_GRACE_MS + 60_000
  const modifiedAt = new Date(oldAt).toISOString()

  const writeTranscript = (name: string, cwd: string) => {
    const file = join(root, name)
    writeFileSync(file, `${JSON.stringify({ cwd })}\n`)
    utimesSync(file, new Date(oldAt), new Date(oldAt))
    return file
  }
  const deletedRootTranscript = writeTranscript('deleted-root.jsonl', deletedTask)
  const deletedMemberTranscript = writeTranscript('deleted-member.jsonl', deletedTaskMember)
  const archivedTranscript = writeTranscript('archived.jsonl', archivedTask)
  const liveTranscript = writeTranscript('live.jsonl', liveTask)
  const projectRootTranscript = writeTranscript('project-root.jsonl', projectPath)

  const instanceId = (repoId: string, uuidSuffix: string) =>
    `${composeWorktreeId(repoId, projectPath)}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}00000000-0000-4000-8000-${uuidSuffix}`
  const deletedWorktreeId = instanceId(repo.id, '000000000001')
  const archivedWorktreeId = instanceId(repo.id, '000000000002')
  const liveWorktreeId = instanceId(repo.id, '000000000003')
  const plainWorktreeId = instanceId(repo.id, '000000000004')
  const movedWorktreeId = instanceId('moved-folder-proj', '000000000005')

  const taskChat = (
    sessionId: string,
    workspaceId: string,
    launchDirectory: string | undefined,
    createdAt: number
  ): AgentSessionRecord =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test fixture with the fields nativeChatWorkspaceFolder reads.
    ({
      sessionId,
      provider: 'claude',
      location: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId,
        workspaceKind: 'git-worktree'
      },
      ...(launchDirectory !== undefined ? { launchDirectory } : {}),
      lease: { claimStatus: 'released', unreconciled: false, handoffStage: null },
      createdAt,
      updatedAt: createdAt
    }) as unknown as AgentSessionRecord

  // Launching an unpinned task-folder chat pins its taskFolderRoot; plain shared-root folder chats stay unpinned.
  const liveUnpinned = taskChat('live-unpinned', liveWorktreeId, undefined, oldAt)
  const pinLaunchDirectory = vi.fn(async () => liveUnpinned)
  await resolveAgentSessionLaunchDirectory(
    { store: { pinLaunchDirectory }, resolveWorkspacePath: async () => liveTask },
    liveUnpinned
  )
  await resolveAgentSessionLaunchDirectory(
    { store: { pinLaunchDirectory }, resolveWorkspacePath: async () => projectPath },
    taskChat('plain-unpinned', plainWorktreeId, undefined, oldAt)
  )
  expect(pinLaunchDirectory.mock.calls).toEqual([['live-unpinned', liveTask]])

  // Removing a task-folder workspace pins any pre-existing unpinned chats for that workspace before metadata is purged.
  host.deps.store.pinLaunchDirectory.mockClear()
  host.deps.store.listRecords.mockReturnValue([
    taskChat('removed-unpinned', deletedWorktreeId, undefined, oldAt),
    taskChat('removed-already-pinned', deletedWorktreeId, deletedTask, oldAt),
    taskChat('other-unpinned', liveWorktreeId, undefined, oldAt)
  ])
  await pinRemovedFolderTaskChatLaunchDirectories(deletedWorktreeId, deletedTask)
  await pinRemovedFolderTaskChatLaunchDirectories(plainWorktreeId, projectPath)
  expect(host.deps.store.pinLaunchDirectory.mock.calls).toEqual([['removed-unpinned', deletedTask]])
  host.deps.store.listRecords.mockReturnValue([])

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double with the catalog methods the sweep reads.
  const store = withCatalogReads({
    getSettings: () => ({ workspaceDir, nestWorkspaces: true }),
    getRepos: () => [repo],
    getFolderWorkspaces: () => [],
    getAllWorktreeMeta: () => ({
      [archivedWorktreeId]: { isArchived: true, taskFolderRoot: archivedTask },
      [liveWorktreeId]: { isArchived: false, taskFolderRoot: liveTask }
    }),
    getAllWorktreeMetaForHost: () => ({})
  }) as unknown as RuntimeStore

  const { cleanup: cleanupWslMove } = await seedRecordedWslMove({
    kind: 'repo',
    id: 'moved-folder-proj',
    displayName: 'multi-repo',
    path: 'Z:\\multi-repo',
    distro: 'Ubuntu'
  })

  try {
    const forgotten: string[] = []
    const deletedTranscripts: string[] = []
    const scopePathsSeen: string[] = []
    const collect =
      <T>(out: string[], idOf: (item: T) => string) =>
      async (items: T[], allow: (item: T) => Promise<boolean>) => {
        let count = 0
        for (const item of items) {
          if (await allow(item)) {
            out.push(idOf(item))
            count += 1
          }
        }
        return { deleted: count, failed: 0, freedBytes: 0 }
      }
    const session = (filePath: string, cwd: string) =>
      ({
        agent: 'claude',
        filePath,
        cwd,
        modifiedAt,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }) as const

    const swept = await sweepDeletedWorkspaceChatHistory({
      store,
      now,
      botsRoot: null,
      listNativeChats: () => [
        taskChat('deleted-task-old', deletedWorktreeId, deletedTask, oldAt),
        taskChat('deleted-task-recent', deletedWorktreeId, deletedTask, recentAt),
        taskChat('archived-task-old', archivedWorktreeId, archivedTask, oldAt),
        taskChat('live-task-old', liveWorktreeId, liveTask, oldAt),
        taskChat('plain-root-old', plainWorktreeId, projectPath, oldAt),
        taskChat('plain-unpinned-old', plainWorktreeId, undefined, oldAt),
        taskChat('wsl-moved-old', movedWorktreeId, movedTask, oldAt)
      ],
      forgetNativeChats: collect(forgotten, (chat) => chat.sessionId),
      listSessions: async (scopePaths) => {
        scopePathsSeen.push(...scopePaths)
        return [
          session(deletedRootTranscript, deletedTask),
          session(deletedMemberTranscript, deletedTaskMember),
          session(archivedTranscript, archivedTask),
          session(liveTranscript, liveTask),
          session(projectRootTranscript, projectPath)
        ]
      },
      deleteSessions: collect(deletedTranscripts, (target) => target.filePath),
      isEnabled: () => true,
      isOrcaChatsEnabled: () => true
    })

    expect(scopePathsSeen).toContain(parent)
    expect(swept.orcaChats.deleted).toBe(1)
    expect(swept.transcripts.deleted).toBe(2)
    expect(forgotten).toEqual(['deleted-task-old'])
    expect(deletedTranscripts.toSorted()).toEqual(
      [deletedRootTranscript, deletedMemberTranscript].toSorted()
    )
  } finally {
    cleanupWslMove()
  }
})
