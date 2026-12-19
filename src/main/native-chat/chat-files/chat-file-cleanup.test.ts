import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import {
  writeAcpInstructionsFile,
  writeAcpInstructionsFolder
} from '../../acp/launch/acp-instructions'
import { antigravitySessionSlotDir } from '../../antigravity/antigravity-session-store'
import {
  deleteAntigravitySessionSlotDir,
  stripAntigravitySessionSlotDir
} from '../../antigravity/antigravity-session-slot-cleanup'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { sweepDeletedWorkspaceChatHistory } from '../../workspaces/cleanup/chat-history/deleted-workspace-chat-history'
import {
  agentSessionContextSnapshotRoot,
  removeAgentSessionContextSnapshot,
  writeAgentSessionContextSnapshot
} from '../conversation-context/agent-session-context-snapshots'
import {
  nativeChatScratchFolderFor,
  nativeChatScratchFolderName,
  nativeChatScratchRootFor
} from '../conversation-files/native-chat-scratch-folder'
import { agentSessionAttachmentStoreRoot } from '../agent-session-attachments/agent-session-attachment-references'
import { mcpAppCallDirectoryName, mcpAppOutcomeRoot } from '../mcp-apps/mcp-app-call-directories'
import { createChatFileCleanup, type ChatFileCleanupRecord } from './chat-file-cleanup'

const tempRoots: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

const silentLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn()
}

function makeRecord(
  sessionId: string,
  provider: AgentSessionRecord['provider'],
  leaseOverrides: Partial<AgentSessionRecord['lease']> = {}
): ChatFileCleanupRecord {
  return {
    sessionId,
    provider,
    lease: {
      sessionId,
      runtimeKind: 'native',
      runtimeFence: 1,
      unreconciled: false,
      claimStatus: 'released',
      ownerProcess: null,
      reservedSpawnToken: null,
      handoffStage: null,
      handoffOperationId: null,
      provenHandleLinkId: null,
      deathEvidence: null,
      lastRenewedAt: 0,
      leaseDeadlineAt: 0,
      claimKeyId: 'test-claim',
      ...leaseOverrides
    }
  }
}

function seedAgySlot(stateDir: string, sessionId: string, canonicalDir: string): string {
  const slot = antigravitySessionSlotDir(stateDir, sessionId)
  mkdirSync(join(slot, 'conversations'), { recursive: true })
  mkdirSync(join(slot, 'brain', 'conv-1'), { recursive: true })
  mkdirSync(join(slot, 'bin'), { recursive: true })
  writeFileSync(join(slot, 'conversations', 'conv-1.db'), 'sqlite-data')
  writeFileSync(join(slot, 'brain', 'conv-1', 'note.md'), 'brain-note')
  writeFileSync(join(slot, 'settings.json'), '{"theme":"dark"}')
  writeFileSync(join(slot, 'antigravity-oauth-token'), '{"access_token":"secret"}')
  writeFileSync(join(slot, 'antigravity-oauth-token.123-abc.tmp'), '{"access_token":"tmp"}')
  writeFileSync(join(slot, 'bin', 'agentapi'), 'binary')
  const canonMcp = join(canonicalDir, 'mcp_oauth_tokens.json')
  mkdirSync(canonicalDir, { recursive: true })
  if (!existsSync(canonMcp)) {
    writeFileSync(canonMcp, '{"shared":"keep"}')
  }
  const canonSkills = join(canonicalDir, 'skills')
  mkdirSync(canonSkills, { recursive: true })
  writeFileSync(join(canonSkills, 'my-skill.md'), 'skill')
  if (process.platform === 'win32') {
    linkSync(canonMcp, join(slot, 'mcp_oauth_tokens.json'))
  } else {
    symlinkSync(canonMcp, join(slot, 'mcp_oauth_tokens.json'))
    symlinkSync(canonSkills, join(slot, 'skills'))
  }
  return slot
}

describe('chat-file-cleanup', () => {
  it('keeps pending receipts after chat loss and only removes empty slots', async () => {
    const stateDirectory = makeTempDir('orca-cleanup-calls-')
    const root = mcpAppOutcomeRoot(agentSessionAttachmentStoreRoot(stateDirectory))
    const seed = (sessionId: string, letter: string, pending = true) => {
      const dir = join(root, mcpAppCallDirectoryName(sessionId, letter.repeat(64)))
      mkdirSync(dir, { recursive: true })
      if (pending) {
        writeFileSync(join(dir, 'receipt'), 'pending')
      }
      return dir
    }
    const first = seed('delete', 'a')
    const second = seed('delete', 'b', false)
    const orphan = seed('orphan', 'c')
    const live = seed('live', 'd')
    const empty = seed('orphan', 'e', false)
    const cleanup = createChatFileCleanup({
      stateDirectory,
      listHeldSessionIds: () => ['live'],
      listRecords: () => [],
      getRecord: () => null,
      hasLiveChild: () => false,
      serialize: (_id, task) => task(),
      deleteSessionCheckpoints: async () => {},
      logger: silentLogger
    })
    await cleanup.chatForgotten(makeRecord('delete', 'codex'))
    expect([first, second, orphan, live].map((dir) => existsSync(dir))).toEqual([
      true,
      false,
      true,
      true
    ])
    await cleanup.sweep()
    expect(existsSync(orphan)).toBe(true)
    expect(existsSync(empty)).toBe(false)
    expect(existsSync(live)).toBe(true)
  })

  it('strips secrets and bin/ at rest for closed Antigravity chats while keeping conversations, brain, and live/kept chats', async () => {
    const stateDir = makeTempDir('orca-cleanup-close-')
    const canonicalDir = makeTempDir('orca-cleanup-canon-')
    const closedAgy = makeRecord('agy-closed', 'antigravity')
    const liveAgy = makeRecord('agy-live', 'antigravity', { claimStatus: 'live' })
    const keptAgy = makeRecord('agy-kept', 'antigravity', { handoffStage: 'recovering' })
    const closedClaude = makeRecord('claude-closed', 'claude')

    const closedSlot = seedAgySlot(stateDir, closedAgy.sessionId, canonicalDir)
    const liveSlot = seedAgySlot(stateDir, liveAgy.sessionId, canonicalDir)
    const keptSlot = seedAgySlot(stateDir, keptAgy.sessionId, canonicalDir)
    const claudeScratch = nativeChatScratchFolderFor(stateDir, closedClaude.sessionId)
    mkdirSync(claudeScratch, { recursive: true })
    writeFileSync(join(claudeScratch, 'chart.html'), '<html/>')

    const records = new Map<string, ChatFileCleanupRecord>([
      [closedAgy.sessionId, closedAgy],
      [liveAgy.sessionId, liveAgy],
      [keptAgy.sessionId, keptAgy],
      [closedClaude.sessionId, closedClaude]
    ])
    const cleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => [...records.keys()],
      listRecords: () => [...records.values()],
      getRecord: (id) => records.get(id),
      hasLiveChild: (id) => id === liveAgy.sessionId,
      serialize: (_id, task) => task(),
      deleteSessionCheckpoints: vi.fn(async () => undefined),
      logger: silentLogger
    })

    await cleanup.chatAgentEnded(closedAgy)
    await cleanup.chatAgentEnded(liveAgy)
    await cleanup.chatAgentEnded(keptAgy)
    await cleanup.chatAgentEnded(closedClaude)

    // Closed Antigravity chat: secrets + bin/ stripped, conversations + brain + canonical targets kept.
    expect(existsSync(join(closedSlot, 'antigravity-oauth-token'))).toBe(false)
    expect(existsSync(join(closedSlot, 'antigravity-oauth-token.123-abc.tmp'))).toBe(false)
    expect(existsSync(join(closedSlot, 'mcp_oauth_tokens.json'))).toBe(false)
    expect(existsSync(join(closedSlot, 'bin'))).toBe(false)
    expect(readFileSync(join(closedSlot, 'conversations', 'conv-1.db'), 'utf8')).toBe('sqlite-data')
    expect(readFileSync(join(closedSlot, 'brain', 'conv-1', 'note.md'), 'utf8')).toBe('brain-note')
    expect(readFileSync(join(canonicalDir, 'mcp_oauth_tokens.json'), 'utf8')).toBe(
      '{"shared":"keep"}'
    )
    expect(readFileSync(join(canonicalDir, 'skills', 'my-skill.md'), 'utf8')).toBe('skill')

    // Live and kept Antigravity chats: never touched.
    expect(existsSync(join(liveSlot, 'antigravity-oauth-token'))).toBe(true)
    expect(existsSync(join(liveSlot, 'bin', 'agentapi'))).toBe(true)
    expect(existsSync(join(keptSlot, 'antigravity-oauth-token'))).toBe(true)
    expect(existsSync(join(keptSlot, 'bin', 'agentapi'))).toBe(true)

    // Closed Claude chat: scratch files kept.
    expect(existsSync(join(claudeScratch, 'chart.html'))).toBe(true)
  })

  it('removes all Orca-owned per-chat files and checkpoints when a chat is forgotten', async () => {
    const stateDir = makeTempDir('orca-cleanup-forget-')
    const canonicalDir = makeTempDir('orca-cleanup-canon-')
    const deleted = makeRecord('chat-delete', 'antigravity')
    const survivor = makeRecord('chat-keep', 'antigravity')

    const deletedSlot = seedAgySlot(stateDir, deleted.sessionId, canonicalDir)
    const survivorSlot = seedAgySlot(stateDir, survivor.sessionId, canonicalDir)

    const deletedScratch = nativeChatScratchFolderFor(stateDir, deleted.sessionId)
    const survivorScratch = nativeChatScratchFolderFor(stateDir, survivor.sessionId)
    mkdirSync(deletedScratch, { recursive: true })
    mkdirSync(survivorScratch, { recursive: true })
    writeFileSync(join(deletedScratch, 'a.html'), 'a')
    writeFileSync(join(survivorScratch, 'b.html'), 'b')

    const deletedInstrFile = await writeAcpInstructionsFile(stateDir, deleted.sessionId, 'rules')
    const deletedInstrDir = await writeAcpInstructionsFolder(
      stateDir,
      deleted.sessionId,
      'sub/rules.md',
      'rules'
    )
    const survivorInstrFile = await writeAcpInstructionsFile(stateDir, survivor.sessionId, 'keep')

    const deletedHandoff = await writeAgentSessionContextSnapshot(
      stateDir,
      deleted.sessionId,
      'snap'
    )
    const survivorHandoff = await writeAgentSessionContextSnapshot(
      stateDir,
      survivor.sessionId,
      'keep'
    )
    tempRoots.push(agentSessionContextSnapshotRoot(stateDir))

    const deleteCheckpoints = vi.fn(async () => undefined)
    const cleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => [survivor.sessionId],
      listRecords: () => [survivor],
      getRecord: (id) => (id === survivor.sessionId ? survivor : undefined),
      hasLiveChild: () => false,
      serialize: (_id, task) => task(),
      deleteSessionCheckpoints: deleteCheckpoints,
      logger: silentLogger
    })

    await cleanup.chatForgotten(deleted)

    expect(existsSync(deletedSlot)).toBe(false)
    expect(existsSync(deletedScratch)).toBe(false)
    expect(existsSync(deletedInstrFile)).toBe(false)
    expect(existsSync(deletedInstrDir)).toBe(false)
    expect(existsSync(deletedHandoff)).toBe(false)
    expect(deleteCheckpoints).toHaveBeenCalledWith(deleted.sessionId)

    // Canonical targets and surviving chat are untouched.
    expect(readFileSync(join(canonicalDir, 'mcp_oauth_tokens.json'), 'utf8')).toBe(
      '{"shared":"keep"}'
    )
    expect(readFileSync(join(canonicalDir, 'skills', 'my-skill.md'), 'utf8')).toBe('skill')
    expect(existsSync(survivorSlot)).toBe(true)
    expect(existsSync(survivorScratch)).toBe(true)
    expect(existsSync(survivorInstrFile)).toBe(true)
    expect(existsSync(survivorHandoff)).toBe(true)
  })

  it('sweeps unowned orphans (with agy 15-min grace), strips held at-rest slots after reconcile, ignores symlinks and null rosters', async () => {
    const stateDir = makeTempDir('orca-cleanup-sweep-')
    const canonicalDir = makeTempDir('orca-cleanup-canon-')
    const now = Date.parse('2026-12-08T12:00:00.000Z')
    const oldDate = new Date(now - 20 * 60_000)
    const freshDate = new Date(now - 5 * 60_000)

    const crashedHeld = makeRecord('agy-crashed', 'antigravity', {
      unreconciled: true,
      claimStatus: 'live'
    })
    const liveHeld = makeRecord('agy-running', 'antigravity', { claimStatus: 'live' })

    const crashedSlot = seedAgySlot(stateDir, crashedHeld.sessionId, canonicalDir)
    const liveSlot = seedAgySlot(stateDir, liveHeld.sessionId, canonicalDir)
    const oldOrphanSlot = seedAgySlot(stateDir, 'agy-orphan-old', canonicalDir)
    const freshOrphanSlot = seedAgySlot(stateDir, 'agy-orphan-fresh', canonicalDir)
    utimesSync(oldOrphanSlot, oldDate, oldDate)
    utimesSync(freshOrphanSlot, freshDate, freshDate)

    // Unowned scratch (including .expired) and acp-instructions
    const orphanScratch = nativeChatScratchFolderFor(stateDir, 'orphan-scratch')
    const orphanExpired = `${nativeChatScratchFolderFor(stateDir, 'orphan-expired')}.expired`
    const heldScratch = nativeChatScratchFolderFor(stateDir, crashedHeld.sessionId)
    mkdirSync(orphanScratch, { recursive: true })
    mkdirSync(orphanExpired, { recursive: true })
    mkdirSync(heldScratch, { recursive: true })

    const instrRoot = join(stateDir, 'acp-instructions')
    mkdirSync(instrRoot, { recursive: true })
    const orphanInstrMd = join(instrRoot, `${nativeChatScratchFolderName('orphan-instr')}.md`)
    const heldInstrMd = join(instrRoot, `${nativeChatScratchFolderName(crashedHeld.sessionId)}.md`)
    writeFileSync(orphanInstrMd, 'orphan')
    writeFileSync(heldInstrMd, 'held')

    // Symlink inside scratch root must never be followed or deleted
    const externalDir = makeTempDir('orca-cleanup-external-')
    writeFileSync(join(externalDir, 'precious.txt'), 'keep')
    const linkName = nativeChatScratchFolderName('symlink-orphan')
    const scratchLink = join(nativeChatScratchRootFor(stateDir), linkName)
    if (process.platform !== 'win32') {
      symlinkSync(externalDir, scratchLink)
    }

    // 1. Null roster removes nothing at all.
    const nullRosterCleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => null,
      listRecords: () => null,
      getRecord: () => undefined,
      hasLiveChild: () => false,
      serialize: (_id, task) => task(),
      deleteSessionCheckpoints: vi.fn(async () => undefined),
      logger: silentLogger,
      now: () => now
    })
    const nullResult = await nullRosterCleanup.sweep()
    expect(nullResult).toEqual({ removed: 0, stripped: 0, failed: 0 })
    expect(existsSync(orphanScratch)).toBe(true)
    expect(existsSync(oldOrphanSlot)).toBe(true)

    // 2. Real sweep reconciles crashed lease, strips crashed slot, removes old orphans, keeps fresh/live/held/symlinks.
    const records = new Map<string, ChatFileCleanupRecord>([
      [crashedHeld.sessionId, crashedHeld],
      [liveHeld.sessionId, liveHeld]
    ])
    const cleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => [...records.keys()],
      listRecords: () => [...records.values()],
      getRecord: (id) => records.get(id),
      hasLiveChild: (id) => id === liveHeld.sessionId,
      serialize: (_id, task) => task(),
      reconcileRestartLeases: async () => {
        // Simulate restart reconciliation releasing the dead crash lease.
        records.set(crashedHeld.sessionId, makeRecord(crashedHeld.sessionId, 'antigravity'))
      },
      deleteSessionCheckpoints: vi.fn(async () => undefined),
      logger: silentLogger,
      now: () => now
    })

    const result = await cleanup.sweep()
    expect(result.failed).toBe(0)
    expect(result.removed).toBe(4) // orphanScratch, orphanExpired, oldOrphanSlot, orphanInstrMd
    expect(result.stripped).toBe(1) // crashedHeld

    expect(existsSync(orphanScratch)).toBe(false)
    expect(existsSync(orphanExpired)).toBe(false)
    expect(existsSync(oldOrphanSlot)).toBe(false)
    expect(existsSync(orphanInstrMd)).toBe(false)

    // Fresh orphan (< 15 min) and held files stay.
    expect(existsSync(freshOrphanSlot)).toBe(true)
    expect(existsSync(heldScratch)).toBe(true)
    expect(existsSync(heldInstrMd)).toBe(true)

    // Crashed held slot stripped after reconcile; live held slot untouched.
    expect(existsSync(join(crashedSlot, 'antigravity-oauth-token'))).toBe(false)
    expect(existsSync(join(crashedSlot, 'bin'))).toBe(false)
    expect(existsSync(join(crashedSlot, 'conversations', 'conv-1.db'))).toBe(true)
    expect(existsSync(join(liveSlot, 'antigravity-oauth-token'))).toBe(true)
    expect(existsSync(join(liveSlot, 'bin', 'agentapi'))).toBe(true)

    if (process.platform !== 'win32') {
      expect(lstatSync(scratchLink).isSymbolicLink()).toBe(true)
      expect(readFileSync(join(externalDir, 'precious.txt'), 'utf8')).toBe('keep')
    }
  })

  it('respects Workspace Cleanup chat-history switch on workspace deletion', async () => {
    const root = makeTempDir('orca-cleanup-ws-')
    const botsRoot = join(root, 'bots')
    mkdirSync(botsRoot, { recursive: true })
    const deletedBotHome = join(botsRoot, 'gone-bot')
    const now = Date.parse('2026-12-08T12:00:00.000Z')
    const oldAt = now - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow fixture matching workspace cleanup reader.
    const chat = {
      sessionId: 'ws-agy-chat',
      provider: 'antigravity',
      location: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: 'folder:fw-gone',
        workspaceKind: 'folder'
      },
      launchDirectory: deletedBotHome,
      lease: { claimStatus: 'released', unreconciled: false, handoffStage: null },
      createdAt: oldAt,
      updatedAt: oldAt
    } as unknown as AgentSessionRecord

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow store fixture for workspace sweep.
    const store = {
      getSettings: () => ({ workspaceDir: join(root, 'workspaces'), nestWorkspaces: true }),
      getRepos: () => [],
      getFolderWorkspaces: () => [],
      getBots: () => [],
      getBotsIncludingPending: () => [],
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeMetaForHost: () => ({})
    } as unknown as RuntimeStore

    const stateDir = makeTempDir('orca-cleanup-ws-state-')
    const canonicalDir = makeTempDir('orca-cleanup-ws-canon-')
    const slot = seedAgySlot(stateDir, chat.sessionId, canonicalDir)
    const cleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => [chat.sessionId],
      listRecords: () => [chat],
      getRecord: () => chat,
      hasLiveChild: () => false,
      serialize: (_id, task) => task(),
      deleteSessionCheckpoints: vi.fn(async () => undefined),
      logger: silentLogger
    })

    // Switch OFF: chat is not forgotten and its slot remains intact.
    await sweepDeletedWorkspaceChatHistory({
      store,
      now,
      botsRoot,
      listNativeChats: () => [chat],
      forgetNativeChats: async (chats) => {
        for (const c of chats) {
          await cleanup.chatForgotten(c)
        }
        return { deleted: chats.length, failed: 0, freedBytes: 0 }
      },
      listSessions: async () => [],
      deleteSessions: async () => ({ deleted: 0, failed: 0, freedBytes: 0 }),
      isEnabled: () => false,
      isOrcaChatsEnabled: () => false
    })
    expect(existsSync(slot)).toBe(true)

    // Switch ON: chat is forgotten and its slot is removed.
    await sweepDeletedWorkspaceChatHistory({
      store,
      now,
      botsRoot,
      listNativeChats: () => [chat],
      forgetNativeChats: async (chats) => {
        for (const c of chats) {
          await cleanup.chatForgotten(c)
        }
        return { deleted: chats.length, failed: 0, freedBytes: 0 }
      },
      listSessions: async () => [],
      deleteSessions: async () => ({ deleted: 0, failed: 0, freedBytes: 0 }),
      isEnabled: () => false,
      isOrcaChatsEnabled: () => true
    })
    expect(existsSync(slot)).toBe(false)
  })

  it('isolates cleanup per host stateDirectory so a remote host never touches another host', async () => {
    const localState = makeTempDir('orca-cleanup-local-')
    const remoteState = makeTempDir('orca-cleanup-remote-')
    const canonicalDir = makeTempDir('orca-cleanup-host-canon-')
    const sharedSessionId = 'shared-id'

    const localSlot = seedAgySlot(localState, sharedSessionId, canonicalDir)
    const remoteSlot = seedAgySlot(remoteState, sharedSessionId, canonicalDir)
    const localScratch = nativeChatScratchFolderFor(localState, sharedSessionId)
    const remoteScratch = nativeChatScratchFolderFor(remoteState, sharedSessionId)
    mkdirSync(localScratch, { recursive: true })
    mkdirSync(remoteScratch, { recursive: true })

    const remoteCleanup = createChatFileCleanup({
      stateDirectory: remoteState,
      listHeldSessionIds: () => [],
      listRecords: () => [],
      getRecord: () => undefined,
      hasLiveChild: () => false,
      serialize: (_id, task) => task(),
      deleteSessionCheckpoints: vi.fn(async () => undefined),
      logger: silentLogger
    })

    await remoteCleanup.chatForgotten(makeRecord(sharedSessionId, 'antigravity'))

    expect(existsSync(remoteSlot)).toBe(false)
    expect(existsSync(remoteScratch)).toBe(false)
    expect(existsSync(localSlot)).toBe(true)
    expect(existsSync(localScratch)).toBe(true)
  })

  it('does not starve unstripped Antigravity slots behind 200 already-clean slots during sweep', async () => {
    const stateDir = makeTempDir('orca-cleanup-starve-')
    const canonicalDir = makeTempDir('orca-cleanup-starve-canon-')
    const records = new Map<string, ChatFileCleanupRecord>()
    for (let i = 0; i < 200; i += 1) {
      const id = `clean-${i}`
      records.set(id, makeRecord(id, 'antigravity'))
      const slot = antigravitySessionSlotDir(stateDir, id)
      mkdirSync(join(slot, 'conversations'), { recursive: true })
    }
    const dirtyIds = ['dirty-201', 'dirty-202', 'dirty-203']
    const dirtySlots = dirtyIds.map((id) => {
      records.set(id, makeRecord(id, 'antigravity'))
      return seedAgySlot(stateDir, id, canonicalDir)
    })

    const cleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => [...records.keys()],
      listRecords: () => [...records.values()],
      getRecord: (id) => records.get(id),
      hasLiveChild: () => false,
      serialize: (_id, task) => task(),
      deleteSessionCheckpoints: vi.fn(async () => undefined),
      logger: silentLogger
    })

    const result = await cleanup.sweep()
    expect(result.stripped).toBe(3)
    for (const slot of dirtySlots) {
      expect(existsSync(join(slot, 'antigravity-oauth-token'))).toBe(false)
      expect(existsSync(join(slot, 'bin'))).toBe(false)
    }

    // Persistent strip failures cap per entry and rotate so later dirty records are not starved.
    const failingRecords = Array.from({ length: 35 }, (_, i) =>
      makeRecord(`fail-${i}`, 'antigravity')
    )
    const okRecord = makeRecord('ok-after-fails', 'antigravity')
    const allRecords = [...failingRecords, okRecord]
    const strippedIds: string[] = []
    const rotatingCleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => allRecords.map((r) => r.sessionId),
      listRecords: () => allRecords,
      getRecord: (id) => allRecords.find((r) => r.sessionId === id),
      hasLiveChild: () => false,
      serialize: (_id, task) => task(),
      deleteSessionCheckpoints: vi.fn(async () => undefined),
      logger: silentLogger,
      entries: [
        {
          name: 'custom-strip',
          stripAtRest: async (r) => {
            if (r.sessionId.startsWith('fail-')) {
              throw new Error('EACCES')
            }
            strippedIds.push(r.sessionId)
            return true
          },
          removeForChat: async () => undefined
        },
        {
          name: 'noop-other-strip',
          appliesToStrip: () => false,
          stripAtRest: async () => false,
          removeForChat: async () => undefined
        }
      ]
    })
    const pass1 = await rotatingCleanup.sweep()
    expect(pass1.failed).toBe(32)
    const pass2 = await rotatingCleanup.sweep()
    expect(pass2.stripped).toBe(1)
    expect(strippedIds).toEqual(['ok-after-fails'])
  })

  it('never follows a symlinked slotDir on strip/delete and preserves standalone slot-local mcp_oauth_tokens.json on strip', async () => {
    const stateDir = makeTempDir('orca-cleanup-slot-guard-')
    const targetDir = makeTempDir('orca-cleanup-slot-target-')
    writeFileSync(join(targetDir, 'antigravity-oauth-token'), 'external-secret')
    mkdirSync(join(targetDir, 'bin'), { recursive: true })
    writeFileSync(join(targetDir, 'bin', 'keep'), 'keep')

    if (process.platform !== 'win32') {
      const linkedSlot = join(stateDir, 'linked-slot')
      symlinkSync(targetDir, linkedSlot)
      expect(await stripAntigravitySessionSlotDir(linkedSlot)).toBe(false)
      expect(existsSync(join(targetDir, 'antigravity-oauth-token'))).toBe(true)
      expect(existsSync(join(targetDir, 'bin', 'keep'))).toBe(true)

      await deleteAntigravitySessionSlotDir(linkedSlot)
      expect(existsSync(linkedSlot)).toBe(false)
      expect(existsSync(join(targetDir, 'antigravity-oauth-token'))).toBe(true)
      expect(existsSync(join(targetDir, 'bin', 'keep'))).toBe(true)
    }

    // Standalone slot-local mcp_oauth_tokens.json (nlink === 1, regular file) stays on strip.
    const localOnlySlot = antigravitySessionSlotDir(stateDir, 'local-mcp-only')
    mkdirSync(join(localOnlySlot, 'bin'), { recursive: true })
    writeFileSync(join(localOnlySlot, 'antigravity-oauth-token'), 'secret')
    writeFileSync(join(localOnlySlot, 'mcp_oauth_tokens.json'), '{"slotOnly":true}')
    writeFileSync(join(localOnlySlot, 'bin', 'agentapi'), 'bin')

    expect(await stripAntigravitySessionSlotDir(localOnlySlot)).toBe(true)
    expect(existsSync(join(localOnlySlot, 'antigravity-oauth-token'))).toBe(false)
    expect(existsSync(join(localOnlySlot, 'bin'))).toBe(false)
    expect(readFileSync(join(localOnlySlot, 'mcp_oauth_tokens.json'), 'utf8')).toBe(
      '{"slotOnly":true}'
    )
  })

  it('invalidates an in-flight hand-off snapshot writer when the chat is forgotten', async () => {
    const stateDir = makeTempDir('orca-cleanup-handoff-race-')
    tempRoots.push(agentSessionContextSnapshotRoot(stateDir))
    let releaseStream!: () => void
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const gate = new Promise<void>((resolve) => {
      releaseStream = resolve
    })
    async function* slowText(): AsyncIterable<string> {
      yield 'part-1'
      markStarted()
      await gate
      yield 'part-2'
    }
    const writePromise = writeAgentSessionContextSnapshot(stateDir, 'race-chat', slowText())
    await started
    await removeAgentSessionContextSnapshot(stateDir, 'race-chat')
    releaseStream()
    await expect(writePromise).rejects.toThrow('Chat context snapshot publication was replaced')
  })
})
