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
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = ''
  }
})

function folderChat(
  sessionId: string,
  workspaceId: string,
  launchDirectory: string,
  createdAt: number
): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test fixture with the fields nativeChatWorkspaceFolder reads.
  return {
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
  } as unknown as AgentSessionRecord
}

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
  const userProjects = join(root, 'projects')
  const deletedBotHome = join(botsRoot, 'deleted-bot')
  const liveBotHome = join(botsRoot, 'live-bot')
  const pendingBotHome = join(botsRoot, 'pending-bot')
  const keptFolderBotHome = join(botsRoot, 'kept-folder-bot')
  const deletedUserFolder = join(userProjects, 'deleted-user-folder')
  mkdirSync(keptFolderBotHome, { recursive: true })
  mkdirSync(userProjects, { recursive: true })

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

  const chats = [
    folderChat('deleted-bot-old', 'folder:fw-deleted', deletedBotHome, oldAt),
    folderChat('deleted-bot-recent', 'folder:fw-deleted', deletedBotHome, recentAt),
    folderChat('live-bot-old', 'folder:fw-live', liveBotHome, oldAt),
    folderChat('pending-bot-old', 'folder:fw-pending', pendingBotHome, oldAt),
    folderChat('kept-folder-old', 'folder:fw-kept', keptFolderBotHome, oldAt),
    folderChat('user-folder-old', 'folder:fw-user', deletedUserFolder, oldAt)
  ]
  const forgotten: string[] = []
  const deletedTranscripts: string[] = []
  const scopePathsSeen: string[] = []
  const swept = await sweepDeletedWorkspaceChatHistory({
    store,
    now,
    botsRoot,
    listNativeChats: () => chats,
    forgetNativeChats: async (group, shouldForget) => {
      for (const chat of group) {
        if (await shouldForget(chat)) {
          forgotten.push(chat.sessionId)
        }
      }
      return { deleted: forgotten.length, failed: 0, freedBytes: 0 }
    },
    listSessions: async (scopePaths) => {
      scopePathsSeen.push(...scopePaths)
      const modifiedAt = new Date(oldAt).toISOString()
      return [
        {
          agent: 'claude',
          filePath: claudeTranscript,
          cwd: deletedBotHome,
          modifiedAt,
          executionHostId: LOCAL_EXECUTION_HOST_ID
        },
        {
          agent: 'claude',
          filePath: userTranscript,
          cwd: deletedUserFolder,
          modifiedAt,
          executionHostId: LOCAL_EXECUTION_HOST_ID
        }
      ]
    },
    deleteSessions: async (targets, shouldDelete) => {
      for (const target of targets) {
        if (await shouldDelete(target)) {
          deletedTranscripts.push(target.filePath)
        }
      }
      return { deleted: deletedTranscripts.length, failed: 0, freedBytes: 0 }
    },
    isEnabled: () => true,
    isOrcaChatsEnabled: () => true
  })

  expect(scopePathsSeen).toContain(botsRoot)
  expect(forgotten).toEqual(['deleted-bot-old'])
  expect(swept.orcaChats.deleted).toBe(1)
  expect(deletedTranscripts).toEqual([claudeTranscript])
  expect(swept.transcripts.deleted).toBe(1)
})
