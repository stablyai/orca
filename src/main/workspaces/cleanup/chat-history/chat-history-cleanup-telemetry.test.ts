import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { chatHistoryCleanupRunSchema } from '../../../../shared/telemetry/schemas/telemetry-deleted-chats-event-schemas'
import { validate } from '../../../telemetry/validator'
import { track } from '../../../telemetry/client'
import { reportChatHistoryCleanupRun } from '../../../telemetry/deleted-chats-telemetry'
import {
  createCodexRolloutDeleteKeptCounts,
  deleteCodexRolloutsPermanently
} from '../../../codex/history/cleanup/codex-rollout-permanent-delete'
import { createCodexWriterLockSession } from '../../../codex/history/cleanup/codex-rollout-writer-lock'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import {
  sweepDeletedWorkspaceChatHistory,
  type ChatHistorySweepParts,
  type ChatHistorySweepSummary
} from './deleted-workspace-chat-history'
import { buildSplitTranscriptResult } from './chat-history-cleanup-telemetry-builder'
import { ChatHistorySweepSchedule } from './chat-history-sweep-schedule'
import * as deletedHistoryModule from './deleted-workspace-chat-history'

vi.mock(import('../../../telemetry/client'), () => ({ track: vi.fn() }))

const tempDirs: string[] = []
const NOW = Date.parse('2026-02-01T12:00:00.000Z')
const OLD_ISO = new Date(NOW - 2 * 3600_000).toISOString()
const FRESH_ISO = new Date(NOW - 5 * 60_000).toISOString()

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeStore(
  repoPath: string,
  workspaces: string,
  opts: { nest?: boolean; liveWs?: string; telemetryOptIn?: boolean } = {}
) {
  return partialRuntimeStore({
    getRepos: () => [{ id: 'r1', path: repoPath, displayName: 'app', badgeColor: '', addedAt: 0 }],
    ...(opts.liveWs
      ? {
          getAllWorktreeMeta: () =>
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep only reads worktree IDs from the map.
            ({ [`r1::${opts.liveWs}`]: { displayName: 'live-ws' } }) as ReturnType<
              ReturnType<typeof partialRuntimeStore>['getAllWorktreeMeta']
            >
        }
      : {}),
    getSettings: () => ({
      workspaceDir: workspaces,
      nestWorkspaces: opts.nest ?? true,
      deleteOrcaChatsWithWorkspace: true,
      deleteAgentTranscriptsWithWorkspace: true,
      telemetry: {
        installId: 'test-install',
        optedIn: opts.telemetryOptIn ?? true,
        existedBeforeTelemetryRelease: false
      }
    })
  })
}

function makeNativeChat(
  sessionId: string,
  workspaceId: string,
  workspaceKind: 'git-worktree' | 'folder' = 'git-worktree'
): AgentSessionRecord {
  const ts = NOW - 2 * 3600_000
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep only reads sessionId, provider, timestamps, location, and lease.
  return {
    sessionId,
    provider: 'claude',
    createdAt: ts,
    updatedAt: ts,
    location: { executionHostId: 'local', wslDistro: null, workspaceKind, workspaceId },
    lease: { unreconciled: false, claimStatus: 'released', handoffStage: null }
  } as unknown as AgentSessionRecord
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.mocked(track).mockReset()
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('chat_history_cleanup_run telemetry', () => {
  it('rejects extra fields so paths, names or ids cannot enter the event', () => {
    const base = {
      trigger: 'hourly',
      outcome: 'completed',
      orca_chats_on: true,
      transcripts_on: true,
      nested_parents_bucket: '1_10',
      orca_chats_deleted_bucket: '0',
      orca_chats_bytes_bucket: '0',
      orca_chats_kept_bucket: '0',
      orca_chats_failed_bucket: '0',
      claude_deleted_bucket: '1_10',
      claude_bytes_bucket: 'lt_10mb',
      claude_kept_bucket: '0',
      claude_failed_bucket: '0',
      codex_deleted_bucket: '0',
      codex_bytes_bucket: '0',
      codex_kept_bucket: '0',
      codex_failed_bucket: '0',
      other_agents_deleted_bucket: '0',
      other_agents_bytes_bucket: '0',
      other_agents_kept_bucket: '0',
      other_agents_failed_bucket: '0',
      out_of_scope_bucket: '0',
      top_kept_reason: 'none',
      elapsed_ms_bucket: 'lt_1s'
    }
    expect(chatHistoryCleanupRunSchema.safeParse(base).success).toBe(true)
    expect(
      chatHistoryCleanupRunSchema.safeParse({ ...base, workspacePath: '/tmp/ws' }).success
    ).toBe(false)
    expect(chatHistoryCleanupRunSchema.safeParse({ ...base, sessionId: 'abc' }).success).toBe(false)
  })

  it('reports per-agent buckets, other_agents in gone folders, out_of_scope and top_kept_reason on completed run', async () => {
    for (const envVar of ['CI', 'GITHUB_ACTIONS', 'DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED']) {
      vi.stubEnv(envVar, '')
    }
    const root = makeTempDir('orca-telemetry-completed-')
    const repoPath = join(root, 'repos', 'app')
    const workspaces = join(root, 'workspaces')
    const goneWs = join(workspaces, 'app', 'gone-ws')
    const liveWs = join(workspaces, 'app', 'live-ws')
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(liveWs, { recursive: true })

    const parts = await sweepDeletedWorkspaceChatHistory({
      store: makeStore(repoPath, workspaces, { liveWs }),
      now: NOW,
      isEnabled: () => true,
      isOrcaChatsEnabled: () => true,
      listNativeChats: () => [
        makeNativeChat('nc-del', `r1::${goneWs}`),
        makeNativeChat('nc-folder', `r1::${goneWs}`, 'folder'),
        makeNativeChat('nc-uncopied', `r1::${goneWs}`)
      ],
      forgetNativeChats: async (chats) => ({
        deleted: chats.filter((c) => c.sessionId === 'nc-del').length,
        failed: 0,
        freedBytes: 0,
        skipped: chats.filter((c) => c.sessionId === 'nc-uncopied').map((c) => c.sessionId)
      }),
      listSessions: async () => [
        {
          agent: 'claude',
          filePath: join(root, 'c1.jsonl'),
          cwd: goneWs,
          modifiedAt: OLD_ISO,
          executionHostId: 'local'
        },
        {
          agent: 'codex',
          filePath: join(root, 'x1.jsonl'),
          cwd: goneWs,
          modifiedAt: OLD_ISO,
          executionHostId: 'local'
        },
        {
          agent: 'claude',
          filePath: join(root, 'c-fresh.jsonl'),
          cwd: goneWs,
          modifiedAt: FRESH_ISO,
          executionHostId: 'local'
        },
        {
          agent: 'gemini',
          filePath: join(root, 'g1.json'),
          cwd: goneWs,
          modifiedAt: OLD_ISO,
          executionHostId: 'local'
        },
        {
          agent: 'pi',
          filePath: join(root, 'p1.jsonl'),
          cwd: goneWs,
          modifiedAt: OLD_ISO,
          executionHostId: 'local'
        },
        {
          agent: 'gemini',
          filePath: join(root, 'g-live.json'),
          cwd: liveWs,
          modifiedAt: OLD_ISO,
          executionHostId: 'local'
        },
        {
          agent: 'claude',
          filePath: join(root, 'remote.jsonl'),
          cwd: goneWs,
          modifiedAt: OLD_ISO,
          executionHostId: 'ssh:host1'
        }
      ],
      deleteSessions: async (targets) => ({
        deleted: targets.length,
        failed: 0,
        freedBytes: 1500,
        byAgent: {
          claude: { deleted: 1, bytes: 500, kept: 0, failed: 0 },
          codex: { deleted: 1, bytes: 1000, kept: 0, failed: 0 }
        }
      }),
      onSummary: () => {}
    })

    reportChatHistoryCleanupRun({
      trigger: 'run-now',
      outcome: parts.telemetry!.outcome,
      orcaChatsOn: true,
      transcriptsOn: true,
      telemetry: parts.telemetry,
      elapsedMs: 120
    })

    expect(track).toHaveBeenCalledTimes(1)
    const [eventName, payload] = vi.mocked(track).mock.calls[0]
    expect(eventName).toBe('chat_history_cleanup_run')
    expect(validate('chat_history_cleanup_run', payload).ok).toBe(true)
    expect(payload).toEqual({
      trigger: 'run-now',
      outcome: 'completed',
      orca_chats_on: true,
      transcripts_on: true,
      nested_parents_bucket: '1_10',
      orca_chats_deleted_bucket: '1_10',
      orca_chats_bytes_bucket: '0',
      orca_chats_kept_bucket: '1_10',
      orca_chats_failed_bucket: '0',
      claude_deleted_bucket: '1_10',
      claude_bytes_bucket: 'lt_10mb',
      claude_kept_bucket: '1_10',
      claude_failed_bucket: '0',
      codex_deleted_bucket: '1_10',
      codex_bytes_bucket: 'lt_10mb',
      codex_kept_bucket: '0',
      codex_failed_bucket: '0',
      other_agents_deleted_bucket: '0',
      other_agents_bytes_bucket: '0',
      other_agents_kept_bucket: '1_10',
      other_agents_failed_bucket: '0',
      out_of_scope_bucket: '1_10',
      top_kept_reason: 'unsupported_agent',
      elapsed_ms_bucket: 'lt_1s'
    })
  })

  it('carries absences across folders without reporting any deleted or kept transcript', async () => {
    const root = makeTempDir('orca-gone-transcripts-')
    const repo = join(root, 'repos', 'app')
    const workspaces = join(root, 'workspaces')
    mkdirSync(repo, { recursive: true })
    mkdirSync(join(workspaces, 'app'), { recursive: true })
    const store = makeStore(repo, workspaces)
    const empty = { deleted: 0, failed: 0, freedBytes: 0 }
    const parts = await sweepDeletedWorkspaceChatHistory({
      store,
      now: NOW,
      isEnabled: () => true,
      listSessions: async () =>
        ['gone-a', 'gone-b'].map((name) => ({
          agent: 'claude' as const,
          filePath: join(root, `${name}.jsonl`),
          cwd: join(workspaces, 'app', name),
          modifiedAt: OLD_ISO,
          executionHostId: 'local' as const
        })),
      deleteSessions: async (targets) =>
        buildSplitTranscriptResult(
          targets.length,
          { ...empty, alreadyAbsent: targets.length },
          0,
          empty
        )
    })
    expect(parts.telemetry?.agents.claude).toEqual({ deleted: 0, failed: 0, kept: 0, bytes: 0 })
    vi.spyOn(deletedHistoryModule, 'deleteChatHistoryOfDeletedWorkspaces').mockResolvedValueOnce(
      parts
    )
    const schedule = new ChatHistorySweepSchedule(store, new AbortController().signal, () => null)
    expect(await schedule.sweepIfDue('run-now', NOW)).toEqual({
      chatHistory: { ...empty, alreadyAbsent: 2 }
    })
  })

  it('reports skipped_no_nested_parents for flat layout', async () => {
    const root = makeTempDir('orca-telemetry-skips-')
    const repoPath = join(root, 'repos', 'app')
    const workspaces = join(root, 'workspaces')
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(workspaces, { recursive: true })

    const flatParts = await sweepDeletedWorkspaceChatHistory({
      store: makeStore(repoPath, workspaces, { nest: false }),
      now: NOW,
      isEnabled: () => true,
      listSessions: async () => [],
      deleteSessions: async () => ({ deleted: 0, failed: 0, freedBytes: 0 }),
      onSummary: () => {}
    })
    expect(flatParts.telemetry?.outcome).toBe('skipped_no_nested_parents')
    expect(flatParts.telemetry?.nestedParents).toBe(0)
  })

  it('reports skipped_catalog_incomplete for symlink loops', async (ctx) => {
    const root = makeTempDir('orca-telemetry-skips-')
    const workspaces = join(root, 'workspaces')
    mkdirSync(workspaces, { recursive: true })
    const loopA = join(root, 'loop-a')
    const loopB = join(root, 'loop-b')
    try {
      symlinkSync(loopB, loopA)
      symlinkSync(loopA, loopB)
    } catch (error) {
      if (
        process.platform === 'win32' &&
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'EPERM'
      ) {
        ctx.skip()
        return
      }
      throw error
    }
    const incompleteParts = await sweepDeletedWorkspaceChatHistory({
      store: makeStore(loopA, workspaces, { nest: true }),
      now: NOW,
      isEnabled: () => true,
      listSessions: async () => [],
      deleteSessions: async () => ({ deleted: 0, failed: 0, freedBytes: 0 }),
      onSummary: () => {}
    })
    expect(incompleteParts.telemetry?.outcome).toBe('skipped_catalog_incomplete')
    expect(incompleteParts.telemetry?.nestedParents).toBe(0)
  })

  it('reports budget_resumed and skips other-agent folder probes when telemetry is off or paused on budget', async () => {
    for (const envVar of ['CI', 'GITHUB_ACTIONS', 'DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED']) {
      vi.stubEnv(envVar, '')
    }
    const root = makeTempDir('orca-telemetry-budget-')
    const repoPath = join(root, 'repos', 'app')
    const workspaces = join(root, 'workspaces')
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(join(workspaces, 'app'), { recursive: true })

    // Budget-paused pass skips other-agent gone-folder probes until the final pass.
    const budgetParts = await sweepDeletedWorkspaceChatHistory({
      store: makeStore(repoPath, workspaces, { telemetryOptIn: true }),
      now: NOW,
      budgetEndsAt: performance.now() - 1,
      isEnabled: () => true,
      listSessions: async () => [
        {
          agent: 'claude',
          filePath: join(root, 'a.jsonl'),
          cwd: join(workspaces, 'app', 'gone-a'),
          modifiedAt: OLD_ISO,
          executionHostId: 'local'
        },
        {
          agent: 'claude',
          filePath: join(root, 'b.jsonl'),
          cwd: join(workspaces, 'app', 'gone-b'),
          modifiedAt: OLD_ISO,
          executionHostId: 'local'
        },
        {
          agent: 'gemini',
          filePath: join(root, 'g.json'),
          cwd: join(workspaces, 'app', 'gone-g'),
          modifiedAt: OLD_ISO,
          executionHostId: 'local'
        }
      ],
      deleteSessions: async (targets) => ({ deleted: targets.length, failed: 0, freedBytes: 100 }),
      onSummary: () => {}
    })
    expect(budgetParts.resumeAfter).toBeDefined()
    expect(budgetParts.telemetry?.outcome).toBe('budget_resumed')
    expect(budgetParts.telemetry?.agents.otherAgents.kept).toBe(0)

    // Telemetry opted out: skips other-agent gone-folder probes completely.
    const optOutParts = await sweepDeletedWorkspaceChatHistory({
      store: makeStore(repoPath, workspaces, { telemetryOptIn: false }),
      now: NOW,
      isEnabled: () => true,
      listSessions: async () => [
        {
          agent: 'gemini',
          filePath: join(root, 'g.json'),
          cwd: join(workspaces, 'app', 'gone-g'),
          modifiedAt: OLD_ISO,
          executionHostId: 'local'
        }
      ],
      deleteSessions: async () => ({ deleted: 0, failed: 0, freedBytes: 0 }),
      onSummary: () => {}
    })
    expect(optOutParts.telemetry?.outcome).toBe('completed')
    expect(optOutParts.telemetry?.agents.otherAgents.kept).toBe(0)
  })

  it('emits chat_history_cleanup_run on timeout and error paths in ChatHistorySweepSchedule', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] })
    const store = partialRuntimeStore({
      getSettings: () => ({
        deleteOrcaChatsWithWorkspace: true,
        deleteAgentTranscriptsWithWorkspace: true
      })
    })
    const abort = new AbortController()
    const schedule = new ChatHistorySweepSchedule(store, abort.signal, () => null)

    vi.spyOn(deletedHistoryModule, 'deleteChatHistoryOfDeletedWorkspaces').mockRejectedValueOnce(
      new Error('disk boom')
    )
    expect((await schedule.sweepIfDue('run-now', NOW)).error).toContain('disk boom')
    expect(vi.mocked(track).mock.calls[0]).toEqual([
      'chat_history_cleanup_run',
      expect.objectContaining({ trigger: 'run-now', outcome: 'failed' })
    ])
    expect(validate('chat_history_cleanup_run', vi.mocked(track).mock.calls[0][1]).ok).toBe(true)

    const hung = Promise.withResolvers<ChatHistorySweepParts>()
    vi.spyOn(deletedHistoryModule, 'deleteChatHistoryOfDeletedWorkspaces').mockReturnValueOnce(
      hung.promise
    )
    const timeoutPromise = schedule.sweepIfDue('hourly', NOW)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect((await timeoutPromise).error).toContain('timed out')
    expect(vi.mocked(track).mock.calls[1]).toEqual([
      'chat_history_cleanup_run',
      expect.objectContaining({
        trigger: 'hourly',
        outcome: 'timed_out',
        elapsed_ms_bucket: '10m_1h'
      })
    ])
    expect(validate('chat_history_cleanup_run', vi.mocked(track).mock.calls[1][1]).ok).toBe(true)

    hung.resolve({
      transcripts: { deleted: 0, failed: 0, freedBytes: 0 },
      orcaChats: { deleted: 0, failed: 0, freedBytes: 0 }
    })
    abort.abort()
  })

  it('reports noWriterLocks instead of openInCodex when Codex homes lack thread-writer-locks', async () => {
    const root = makeTempDir('orca-telemetry-nolocks-')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const homeWithoutLocks = join(root, 'codex-old')
    const homeWithLocks = join(root, 'codex-new')
    const id = '00000001-0000-4000-8000-000000000001'
    const stem = join('sessions', '2026', '01', '01', `rollout-2026-01-01T10-00-00-${id}.jsonl`)
    const oldFile = join(homeWithoutLocks, stem)
    const newFile = join(homeWithLocks, stem)
    mkdirSync(dirname(oldFile), { recursive: true })
    mkdirSync(dirname(newFile), { recursive: true })
    mkdirSync(join(homeWithLocks, 'thread-writer-locks'), { recursive: true })
    writeFileSync(join(homeWithLocks, 'thread-writer-locks', `${id}.lock`), '')
    const written = new Date('2026-01-01T10:00:00.000Z')
    const content = `${JSON.stringify({ type: 'session_meta', payload: { cwd: join(root, 'gone') } })}\n`
    for (const f of [oldFile, newFile]) {
      writeFileSync(f, content)
      utimesSync(f, written, written)
    }

    const lockSessionOld = createCodexWriterLockSession()
    expect(await lockSessionOld.check?.([homeWithoutLocks], stem)).toBe('noWriterLocks')
    const keptNoLocks = createCodexRolloutDeleteKeptCounts()
    const resNoLocks = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: oldFile }],
      async () => true,
      async () => ({ homes: [homeWithoutLocks], protectedRoots: [] }),
      undefined,
      async () => true,
      { writerLocks: lockSessionOld, kept: keptNoLocks }
    )
    expect(resNoLocks.deleted).toBe(0)
    expect(keptNoLocks).toMatchObject({ noWriterLocks: 1, openInCodex: 0 })

    const lockSessionNew = createCodexWriterLockSession({ sweepLockFolder: async () => 'swept' })
    expect(await lockSessionNew.check?.([homeWithLocks], stem)).toBe('openInCodex')
    const keptOpen = createCodexRolloutDeleteKeptCounts()
    const resOpen = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: newFile }],
      async () => true,
      async () => ({ homes: [homeWithLocks], protectedRoots: [] }),
      undefined,
      async () => true,
      { writerLocks: lockSessionNew, kept: keptOpen }
    )
    expect(resOpen.deleted).toBe(0)
    expect(keptOpen).toMatchObject({ openInCodex: 1, noWriterLocks: 0 })

    const repoPath = join(root, 'repos', 'app')
    const workspaces = join(root, 'workspaces')
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(join(workspaces, 'app'), { recursive: true })
    let capturedSummary: ChatHistorySweepSummary | undefined
    const sweepKept = createCodexRolloutDeleteKeptCounts()
    const sweepParts = await sweepDeletedWorkspaceChatHistory({
      store: makeStore(repoPath, workspaces),
      now: NOW,
      codexKept: sweepKept,
      isEnabled: () => true,
      listSessions: async () => [
        {
          agent: 'codex',
          filePath: oldFile,
          cwd: join(workspaces, 'app', 'gone-ws'),
          modifiedAt: written.toISOString(),
          executionHostId: 'local'
        }
      ],
      deleteSessions: (targets, shouldDelete, stillGone) =>
        deleteCodexRolloutsPermanently(
          targets,
          shouldDelete,
          async () => ({ homes: [homeWithoutLocks], protectedRoots: [] }),
          undefined,
          stillGone,
          { writerLocks: createCodexWriterLockSession(), kept: sweepKept }
        ),
      onSummary: (summary) => {
        capturedSummary = summary
      }
    })
    expect(capturedSummary?.kept).toMatchObject({ noWriterLocks: 1, openInCodex: 0 })
    expect(sweepParts.telemetry?.topKeptReason).toBe('no_writer_locks')
  })
})
