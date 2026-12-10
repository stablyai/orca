import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { sweepDeletedWorkspaceChatHistory } from './deleted-workspace-chat-history'
import { forgetHostNativeChats } from './deleted-workspace-native-chats'

const host = vi.hoisted(() => ({
  deps: { store: { readOnly: false, forgetIdleChat: vi.fn(async () => true) } },
  serialize: (_sessionId: string, work: () => Promise<boolean>) => work(),
  hasSession: () => false,
  isSessionTabVisible: () => false,
  mutations: { removeStatus: vi.fn() }
}))
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => host
}))

let root = ''
afterEach(() => {
  void (root && rmSync(root, { recursive: true, force: true }))
  root = ''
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

it('drops a swept chat from the status readers, so its usage-limit stop goes too', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these fields.
  const chat = {
    sessionId: 'swept',
    provider: 'codex',
    location: {},
    createdAt: 1
  } as unknown as AgentSessionRecord
  const result = await forgetHostNativeChats([chat], async () => true)
  expect(result.deleted).toBe(1)
  expect(host.mutations.removeStatus).toHaveBeenCalledWith([{ sessionId: 'swept', agent: 'codex' }])
})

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

it('requires both bot-home and folder tombstone checks to allow deletion', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-tombstones-'))
  const botsRoot = join(root, 'bots')
  const kept = join(botsRoot, 'kept')
  const gone = join(botsRoot, 'gone')
  mkdirSync(kept, { recursive: true })
  const now = Date.parse('2026-06-01T12:00:00.000Z')
  const oldAt = now - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
  const removedAt = now - 30_000
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these catalog methods.
  const store = {
    getSettings: () => ({ workspaceDir: join(root, 'workspaces'), nestWorkspaces: true }),
    getRepos: () => [],
    getFolderWorkspaces: () => [],
    getBots: () => [],
    getBotsIncludingPending: () => [],
    getAllWorktreeMeta: () => ({}),
    getAllWorktreeMetaForHost: () => ({}),
    getDeletedWorkspaceFolders: () => [
      { path: kept, worktreeId: 'folder:kept', removedAt },
      { path: gone, worktreeId: 'folder:gone', removedAt }
    ]
  } as unknown as RuntimeStore
  const forgotten: string[] = []
  await sweepDeletedWorkspaceChatHistory({
    store,
    now,
    botsRoot,
    listNativeChats: () => [
      folderChat('keep', 'folder:kept', kept, oldAt),
      folderChat('delete', 'folder:gone', gone, oldAt)
    ],
    forgetNativeChats: async (chats, allow) => {
      for (const chat of chats) {
        if (await allow(chat)) {
          forgotten.push(chat.sessionId)
        }
      }
      return { deleted: forgotten.length, failed: 0, freedBytes: 0 }
    },
    listSessions: async () => [],
    deleteSessions: async () => ({ deleted: 0, failed: 0, freedBytes: 0 }),
    isEnabled: () => true,
    isOrcaChatsEnabled: () => true
  })
  expect(forgotten).toEqual(['delete'])
})
