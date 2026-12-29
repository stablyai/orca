import { createHash, randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotChatTreeHost } from '../../../../../bots/chat-tree/bot-chat-tree-host'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createWorkerReleaseFixture,
  type WorkerReleaseFixture
} from '../../orchestration/worker/release/worker-release.test-fixture'
import { admitRpcRequest } from '../../../dispatch/rpc-request-admission-prologue'
import { buildRegistry, type RpcMethod, type RpcStreamingMethod } from '../../../core'
import {
  decodeWorkerOutputCursor,
  encodeWorkerOutputCursor
} from '../../../../orchestration/workers/transcripts/worker-output-cursor'
import { BOT_WORKER_ARCHIVE_READ_RPC_METHOD, readBotWorkerArchive } from './worker-archive-read'
import type { AgentSessionRecordReader } from '../../../../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

const fixtures: WorkerReleaseFixture[] = []
const tempFiles: string[] = []

function setup() {
  const fixture = createWorkerReleaseFixture()
  fixtures.push(fixture)
  setStructuredAgentSessionHost(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: archive deletion guard reads only deps.store.deletedChats.hasSession.
    { deps: { store: { deletedChats: { hasSession: () => false } } } } as never
  )
  return fixture
}

function makeBot(id: string, folderWorkspaceId: string): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only need bot identity and folder workspace fields read by buildBotChatBase.
  return {
    id,
    name: `Bot ${id}`,
    folderWorkspaceId,
    agent: 'claude',
    members: [],
    shares: []
  } as unknown as Bot
}

function makeSessionRecords(
  entries: { sessionId: string; workspaceId: string }[]
): AgentSessionRecordReader {
  const records = entries.map((entry) => ({
    sessionId: entry.sessionId,
    location: { executionHostId: 'local', workspaceId: entry.workspaceId },
    agent: 'claude',
    createdAt: Date.parse('2026-12-28T12:00:00.000Z') - 10_000,
    updatedAt: Date.parse('2026-12-28T12:00:00.000Z') - 1_000
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal reader satisfies readBotChatBase for synthetic test sessions.
  return {
    listRecords: () => records,
    getRecord: (id: string) => records.find((r) => r.sessionId === id) ?? null,
    getLineage: (id: string) => ({ rootSessionId: id, sessionIds: [id] })
  } as unknown as AgentSessionRecordReader
}

function makeHost(args: {
  fixture: WorkerReleaseFixture
  bots: Bot[]
  sessionRecords: AgentSessionRecordReader
  deletedSessions?: Set<string>
}): BotChatTreeHost {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host covers every method resolveBotPlacedDispatch reads.
  return {
    bots: () => args.bots,
    externalConversations: () => [],
    automations: () => [],
    automationRuns: () => [],
    statusRows: () => [],
    chatTabs: async () => [],
    sessionRecords: async () => args.sessionRecords,
    db: () => args.fixture.db,
    dispatchWorkers: async () => [],
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
    chatDeleted: (sessionId: string) => args.deletedSessions?.has(sessionId) ?? false
  } as unknown as BotChatTreeHost
}

function jsonlReply(uuid: string, text: string): string {
  return `${JSON.stringify({
    type: 'assistant',
    uuid,
    timestamp: '2026-12-28T00:00:00.000Z',
    message: { role: 'assistant', content: [{ type: 'text', text }] }
  })}\n`
}

function saveTranscriptFile(f: WorkerReleaseFixture, resourceId: string, lines: string[]): string {
  const id = `archive-88729-${randomUUID()}`
  const path = f.saveSession(resourceId, id)
  tempFiles.push(path)
  writeFileSync(path, lines.join(''))
  return path
}

function seedDispatch(
  f: WorkerReleaseFixture,
  args: {
    dispatchId: string
    creatorSessionId: string
    taskId: string
    title: string
    worktreeId: string
    workerState: 'succeeded' | 'failed' | 'ready'
    releaseState?: 'released' | 'retained' | 'not_requested'
    terminalHandle?: string | null
    workerSessionId?: string | null
    archive?: { kind: 'transcript_pin' | 'terminal_tail'; content: string }
    transcriptLines?: string[]
    lastError?: string | null
  }
) {
  const { db } = f
  const runId = `run_${args.dispatchId}`
  db.db
    .prepare(`INSERT OR IGNORE INTO runs (id, objective) VALUES (?, ?)`)
    .run(runId, `Run ${args.dispatchId}`)
  db.db
    .prepare(
      `INSERT INTO tasks (id, run_id, task_title, display_name, spec, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
    )
    .run(
      args.taskId,
      runId,
      args.title,
      args.title,
      'Synthetic test task',
      args.workerState === 'succeeded'
        ? 'completed'
        : args.workerState === 'failed'
          ? 'failed'
          : 'dispatched'
    )
  const dispatchStatus =
    args.workerState === 'succeeded'
      ? 'completed'
      : args.workerState === 'failed'
        ? 'failed'
        : 'dispatched'
  const handle = args.terminalHandle === undefined ? `term_${args.dispatchId}` : args.terminalHandle
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (
        id, run_id, task_id, creator_orca_session_id, assignee_handle, assignee_orca_session_id,
        status, last_failure, created_at, dispatched_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '-10 minutes'), datetime('now', '-10 minutes'),
        CASE WHEN ? IN ('completed', 'failed') THEN datetime('now', '-1 minute') ELSE NULL END)`
    )
    .run(
      args.dispatchId,
      runId,
      args.taskId,
      args.creatorSessionId,
      handle,
      args.workerSessionId ?? null,
      dispatchStatus,
      args.lastError ?? null,
      dispatchStatus
    )
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (
        dispatch_id, state, stage, worktree_id, agent_terminal_handle, setup_state,
        effects, residual_resources, start_options, last_error, created_at, updated_at
      ) VALUES (?, ?, 'settled', ?, ?, 'not_applicable', '[]', '[]', '{}', ?, datetime('now', '-10 minutes'), datetime('now', '-1 minute'))`
    )
    .run(args.dispatchId, args.workerState, args.worktreeId, handle, args.lastError ?? null)
  const resourceId = `res_${args.dispatchId}`
  if (handle) {
    const releaseState = args.releaseState ?? 'released'
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (
          id, terminal_handle, pane_key, process_incarnation, host_scope, worktree_id,
          origin_dispatch_id, owner_dispatch_id, ownership_state, release_state, created_at, updated_at
        ) VALUES (?, ?, ?, ?, '{"kind":"local","hostId":"local"}', ?, ?, ?, ?, ?, datetime('now', '-10 minutes'), datetime('now', '-1 minute'))`
      )
      .run(
        resourceId,
        handle,
        `pane_${args.dispatchId}`,
        `pty_${args.dispatchId}:${randomUUID()}`,
        args.worktreeId,
        args.dispatchId,
        args.dispatchId,
        releaseState === 'released' ? 'released' : 'owned',
        releaseState
      )
  }
  let transcriptPath: string | undefined
  if (args.transcriptLines && handle) {
    transcriptPath = saveTranscriptFile(f, resourceId, args.transcriptLines)
  }
  if (args.archive) {
    db.terminalArchives.storeWorkerTerminalArchive({
      dispatchId: args.dispatchId,
      resourceId,
      kind: args.archive.kind,
      content: args.archive.content
    })
  }
  return { resourceId, transcriptPath }
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  for (const file of tempFiles.splice(0)) {
    rmSync(file, { force: true })
  }
  for (const fixture of fixtures.splice(0)) {
    fixture.db.close()
  }
  vi.restoreAllMocks()
})

function setupLocalBot() {
  const f = setup()
  vi.spyOn(f.runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => {})
  const host = makeHost({
    fixture: f,
    bots: [makeBot('bot-a', 'folder-a')],
    sessionRecords: makeSessionRecords([
      { sessionId: 'sess-a', workspaceId: folderWorkspaceKey('folder-a') }
    ])
  })
  return { f, host }
}

describe('bots.workerArchiveRead (#88729)', () => {
  it('enforces bot-scoped, owner-only access and refuses cross-bot, peer, and deleted-chat reads', async () => {
    const f = setup()
    vi.spyOn(f.runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => {})
    const botA = makeBot('bot-a', 'folder-a')
    const botB = makeBot('bot-b', 'folder-b')
    const host = makeHost({
      fixture: f,
      bots: [botA, botB],
      sessionRecords: makeSessionRecords([
        { sessionId: 'sess-a', workspaceId: folderWorkspaceKey('folder-a') },
        { sessionId: 'sess-b', workspaceId: folderWorkspaceKey('folder-b') }
      ]),
      deletedSessions: new Set(['worker-deleted-chat'])
    })

    expect(BOT_WORKER_ARCHIVE_READ_RPC_METHOD.callers).toEqual({
      phone: 'refused',
      teammate: 'refused'
    })

    seedDispatch(f, {
      dispatchId: 'disp-b',
      creatorSessionId: 'sess-b',
      taskId: 'task-b',
      title: 'Secret Bot B worker',
      worktreeId: 'repo::/deleted/b',
      workerState: 'succeeded',
      archive: {
        kind: 'transcript_pin',
        content: JSON.stringify({
          version: 2,
          agent: 'claude',
          processIncarnation: 'inc-b',
          messages: [
            { id: 'm1', role: 'assistant', blocks: [{ type: 'text', text: 'bot-b secret' }] }
          ],
          limited: false,
          warnings: []
        })
      }
    })
    seedDispatch(f, {
      dispatchId: 'disp-deleted',
      creatorSessionId: 'sess-a',
      taskId: 'task-del',
      title: 'Deleted chat worker',
      worktreeId: 'repo::/deleted/chat',
      workerState: 'succeeded',
      workerSessionId: 'worker-deleted-chat',
      archive: {
        kind: 'transcript_pin',
        content: JSON.stringify({
          version: 2,
          agent: 'claude',
          processIncarnation: 'inc-del',
          messages: [
            { id: 'm1', role: 'assistant', blocks: [{ type: 'text', text: 'deleted secret' }] }
          ],
          limited: false,
          warnings: []
        })
      }
    })

    const crossBot = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-b' },
      { host }
    )
    expect(crossBot).toMatchObject({
      status: 'unavailable',
      reason: 'not_found_or_expired',
      dispatchId: 'disp-b',
      attempt: null
    })
    expect(JSON.stringify(crossBot)).not.toContain('Secret Bot B')
    expect(JSON.stringify(crossBot)).not.toContain('bot-b secret')

    const peer = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-b', dispatchId: 'disp-b' },
      { host, isPeerCaller: true }
    )
    expect(peer).toMatchObject({ status: 'unavailable', reason: 'forbidden', attempt: null })

    const deleted = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-deleted' },
      { host }
    )
    expect(deleted).toMatchObject({
      status: 'unavailable',
      reason: 'chat_deleted',
      dispatchId: 'disp-deleted',
      attempt: null
    })
    expect(JSON.stringify(deleted)).not.toContain('deleted secret')
  })

  it('distinguishes separate attempts sharing the exact same worktree path and reports completeness accurately', async () => {
    const { f, host } = setupLocalBot()

    const reusedWorktreeId = 'repo::/worktrees/shared-feature'
    seedDispatch(f, {
      dispatchId: 'disp-attempt-1',
      creatorSessionId: 'sess-a',
      taskId: 'task-1',
      title: 'Attempt 1',
      worktreeId: reusedWorktreeId,
      workerState: 'succeeded',
      archive: {
        kind: 'transcript_pin',
        content: JSON.stringify({
          version: 2,
          agent: 'claude',
          processIncarnation: 'inc-1',
          messages: [
            {
              id: 'm1',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'first attempt output' }]
            }
          ],
          limited: false,
          warnings: []
        })
      }
    })
    seedDispatch(f, {
      dispatchId: 'disp-attempt-2',
      creatorSessionId: 'sess-a',
      taskId: 'task-2',
      title: 'Attempt 2',
      worktreeId: reusedWorktreeId,
      workerState: 'succeeded',
      archive: {
        kind: 'transcript_pin',
        content: JSON.stringify({
          version: 2,
          agent: 'claude',
          processIncarnation: 'inc-2',
          messages: [
            {
              id: 'm2',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'second attempt clipped' }]
            }
          ],
          limited: true,
          clipping: ['transcript_payload'],
          warnings: ['Oversized transcript text was clipped.']
        })
      }
    })
    seedDispatch(f, {
      dispatchId: 'disp-partial',
      creatorSessionId: 'sess-a',
      taskId: 'task-3',
      title: 'Partial worker',
      worktreeId: reusedWorktreeId,
      workerState: 'succeeded',
      archive: {
        kind: 'transcript_pin',
        content: JSON.stringify({
          version: 2,
          agent: 'claude',
          processIncarnation: 'inc-3',
          messages: [
            { id: 'm3', role: 'assistant', blocks: [{ type: 'text', text: 'latest page only' }] }
          ],
          limited: true,
          warnings: ['Older transcript messages were omitted from the bounded archive.']
        })
      }
    })

    const first = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-attempt-1' },
      { host }
    )
    const second = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-attempt-2' },
      { host }
    )
    const partial = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-partial' },
      { host }
    )

    expect(first).toMatchObject({
      status: 'transcript',
      completeness: 'complete',
      attempt: { dispatchId: 'disp-attempt-1', worktreeId: reusedWorktreeId, provider: 'claude' }
    })
    expect(JSON.stringify(first)).toContain('first attempt output')
    expect(JSON.stringify(first)).not.toContain('second attempt clipped')

    expect(second).toMatchObject({
      status: 'transcript',
      completeness: 'clipped',
      attempt: { dispatchId: 'disp-attempt-2', worktreeId: reusedWorktreeId, provider: 'claude' }
    })
    expect(JSON.stringify(second)).toContain('second attempt clipped')

    expect(partial).toMatchObject({
      status: 'transcript',
      completeness: 'partial',
      attempt: { dispatchId: 'disp-partial' }
    })
  })

  it('serves terminal-only archives with pagination and reports missing/never-started/active states cleanly', async () => {
    const { f, host } = setupLocalBot()

    seedDispatch(f, {
      dispatchId: 'disp-term',
      creatorSessionId: 'sess-a',
      taskId: 'task-term',
      title: 'Terminal only worker',
      worktreeId: 'repo::/deleted/term',
      workerState: 'succeeded',
      archive: {
        kind: 'terminal_tail',
        content: JSON.stringify({
          lines: ['line 1', 'line 2', 'line 3'],
          truncated: true,
          terminalStatus: 'exited',
          warnings: ['Captured terminal tail only.'],
          fallbackReason: 'session_not_reported'
        })
      }
    })
    seedDispatch(f, {
      dispatchId: 'disp-no-archive',
      creatorSessionId: 'sess-a',
      taskId: 'task-none',
      title: 'No archive worker',
      worktreeId: 'repo::/deleted/none',
      workerState: 'succeeded'
    })
    seedDispatch(f, {
      dispatchId: 'disp-never-started',
      creatorSessionId: 'sess-a',
      taskId: 'task-fail',
      title: 'Failed start',
      worktreeId: 'repo::/deleted/fail',
      workerState: 'failed',
      terminalHandle: null,
      lastError: 'spawn failed'
    })
    const missingTranscriptPath = `/tmp/missing-${createHash('sha256').update(randomUUID()).digest('hex')}.jsonl`
    seedDispatch(f, {
      dispatchId: 'disp-transcript-gone',
      creatorSessionId: 'sess-a',
      taskId: 'task-gone',
      title: 'Deleted transcript',
      worktreeId: 'repo::/deleted/gone',
      workerState: 'succeeded',
      archive: {
        kind: 'transcript_pin',
        content: JSON.stringify({
          version: 3,
          agent: 'claude',
          sessionId: 'missing-session',
          transcriptPath: missingTranscriptPath
        })
      }
    })
    const { transcriptPath } = seedDispatch(f, {
      dispatchId: 'disp-settled-missing',
      creatorSessionId: 'sess-a',
      taskId: 'task-missing',
      title: 'Settled missing worker',
      worktreeId: 'repo::/deleted/missing',
      workerState: 'succeeded',
      releaseState: 'retained',
      transcriptLines: [jsonlReply('msg-1', 'preserved without mutating custody')]
    })
    vi.spyOn(f.runtime.parts.queries, 'showTerminal').mockRejectedValue(
      new Error('terminal missing')
    )
    vi.spyOn(f.runtime.parts.records, 'getTerminalPaneKey').mockReturnValue(null)
    vi.spyOn(f.runtime.parts.records, 'getTerminalProcessIncarnation').mockReturnValue(null)

    const page1 = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-term', limit: 2 },
      { host }
    )
    expect(page1).toMatchObject({
      status: 'terminal-only',
      completeness: 'clipped',
      lines: ['line 1', 'line 2'],
      hasMore: true,
      fallbackReason: 'session_not_reported'
    })
    if (page1.status === 'terminal-only' && page1.cursor !== null) {
      const page2 = await readBotWorkerArchive(
        f.runtime,
        {
          botId: 'bot-a',
          dispatchId: 'disp-term',
          source: 'terminal',
          cursor: page1.cursor,
          limit: 2
        },
        { host }
      )
      expect(page2).toMatchObject({
        status: 'terminal-only',
        lines: ['line 3'],
        hasMore: false
      })
    }

    expect(
      await readBotWorkerArchive(
        f.runtime,
        { botId: 'bot-a', dispatchId: 'disp-no-archive' },
        { host }
      )
    ).toMatchObject({ status: 'unavailable', reason: 'no_archive' })

    expect(
      await readBotWorkerArchive(
        f.runtime,
        { botId: 'bot-a', dispatchId: 'disp-never-started' },
        { host }
      )
    ).toMatchObject({ status: 'unavailable', reason: 'never_started' })

    const gone = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-transcript-gone' },
      { host }
    )
    expect(gone).toMatchObject({ status: 'unavailable', reason: 'transcript_deleted' })
    expect(JSON.stringify(gone)).not.toContain(missingTranscriptPath)

    const beforeCustody =
      f.db.workerTerminals.getWorkerTerminalResourceByOwner('disp-settled-missing')
    const settledMissing = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-settled-missing' },
      { host }
    )
    expect(settledMissing).toMatchObject({ status: 'transcript', completeness: 'complete' })
    expect(JSON.stringify(settledMissing)).toContain('preserved without mutating custody')
    expect(transcriptPath).toBeTruthy()
    expect(f.db.workerTerminals.getWorkerTerminalResourceByOwner('disp-settled-missing')).toEqual(
      beforeCustody
    )
    expect(f.db.terminalArchives.getWorkerTerminalArchive('disp-settled-missing')).toBeUndefined()

    seedDispatch(f, {
      dispatchId: 'disp-active',
      creatorSessionId: 'sess-a',
      taskId: 'task-active',
      title: 'Active worker',
      worktreeId: 'repo::/active/worktree',
      workerState: 'ready',
      releaseState: 'not_requested'
    })
    expect(
      await readBotWorkerArchive(f.runtime, { botId: 'bot-a', dispatchId: 'disp-active' }, { host })
    ).toMatchObject({ status: 'unavailable', reason: 'still_active' })

    expect(
      await readBotWorkerArchive(
        f.runtime,
        { botId: 'bot-a', dispatchId: 'disp-expired' },
        { host }
      )
    ).toMatchObject({ status: 'unavailable', reason: 'not_found_or_expired', attempt: null })

    // Thread [2]: archive of a settled dispatch whose terminal moved to a follow-up remains readable.
    seedDispatch(f, {
      dispatchId: 'disp-prior',
      creatorSessionId: 'sess-a',
      taskId: 'task-prior',
      title: 'Handed off worker',
      worktreeId: 'repo::/wt/prior',
      workerState: 'succeeded',
      releaseState: 'not_requested',
      archive: {
        kind: 'transcript_pin',
        content: JSON.stringify({
          version: 2,
          agent: 'claude',
          processIncarnation: 'inc-prior',
          messages: [
            { id: 'mp-1', role: 'assistant', blocks: [{ type: 'text', text: 'prior archive ok' }] }
          ],
          limited: false,
          warnings: []
        })
      }
    })
    f.db.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET owner_dispatch_id = 'disp-followup',
                prior_owner_dispatch_ids = '["disp-prior"]'
          WHERE owner_dispatch_id = 'disp-prior'`
      )
      .run()
    const priorRead = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-prior' },
      { host }
    )
    expect(priorRead).toMatchObject({ status: 'transcript' })
    expect(JSON.stringify(priorRead)).toContain('prior archive ok')

    // Thread [3]: an exact exited observation returns no_archive rather than still_active.
    vi.spyOn(f.runtime.parts.records, 'getTerminalPaneKey').mockReturnValue('pane-active')
    vi.spyOn(f.runtime.parts.records, 'getTerminalProcessIncarnation').mockReturnValue('inc-exited')
    vi.spyOn(f.runtime.parts.queries, 'showTerminal').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: inspectWorkerTerminal reads connected, status, and incarnation.
      {
        connected: false,
        status: 'exited',
        processIncarnation: 'inc-exited'
      } as never
    )
    f.db.db
      .prepare(`UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = 'disp-active'`)
      .run()
    f.db.db
      .prepare(
        `UPDATE dispatch_contexts SET process_incarnation = 'inc-exited', assignee_pane_key = 'pane-active' WHERE id = 'disp-active'`
      )
      .run()
    f.db.db
      .prepare(
        `UPDATE worker_terminal_resources SET process_incarnation = 'inc-exited', pane_key = 'pane-active' WHERE owner_dispatch_id = 'disp-active'`
      )
      .run()
    const exited = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-active' },
      { host }
    )
    expect(exited).toMatchObject({ status: 'unavailable', reason: 'no_archive' })
  })

  it('keeps continuation-only transcript reads marked partial at EOF', async () => {
    const { f, host } = setupLocalBot()
    seedDispatch(f, {
      dispatchId: 'disp-cursor',
      creatorSessionId: 'sess-a',
      taskId: 'task-cursor',
      title: 'Paged transcript',
      worktreeId: 'repo::/wt/cursor',
      workerState: 'succeeded',
      archive: {
        kind: 'transcript_pin',
        content: JSON.stringify({
          version: 2,
          agent: 'claude',
          processIncarnation: 'inc-cursor',
          messages: [
            { id: 'c1', role: 'assistant', blocks: [{ type: 'text', text: 'first' }] },
            { id: 'c2', role: 'assistant', blocks: [{ type: 'text', text: 'second' }] }
          ],
          limited: false,
          warnings: []
        })
      }
    })
    const page1 = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-cursor', limit: 1 },
      { host }
    )
    expect(page1).toMatchObject({ status: 'transcript', completeness: 'partial' })
    if (page1.status !== 'transcript' || page1.cursor === null) {
      throw new Error('Expected transcript page with non-null cursor')
    }
    const page2 = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-cursor', cursor: page1.cursor, limit: 1 },
      { host }
    )
    expect(page2).toMatchObject({ status: 'transcript', completeness: 'partial', hasMore: false })

    // Forward cursor before EOF must report hasMore=true (Thread 5087455214).
    const decoded = decodeWorkerOutputCursor(page1.cursor, 'disp-cursor')
    if (!decoded) {
      throw new Error('Expected decodable transcript cursor')
    }
    const startCursor = encodeWorkerOutputCursor(
      'disp-cursor',
      'transcript',
      decoded.sourceIdentity ?? '',
      0
    )
    const forward = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-cursor', cursor: startCursor, limit: 1 },
      { host }
    )
    expect(forward).toMatchObject({ status: 'transcript', completeness: 'partial', hasMore: true })
  })

  it('never leaks a follow-up resume_session when reading a prior owner with no stored archive', async () => {
    const { f, host } = setupLocalBot()
    const { transcriptPath: followupTranscript } = seedDispatch(f, {
      dispatchId: 'disp-prior-no-arch',
      creatorSessionId: 'sess-a',
      taskId: 'task-prior-no-arch',
      title: 'Prior owner without archive',
      worktreeId: 'repo::/wt/prior-no-arch',
      workerState: 'succeeded',
      releaseState: 'not_requested',
      transcriptLines: [jsonlReply('secret-b', 'FOLLOWUP B TRANSCRIPT MUST NOT LEAK')]
    })
    expect(followupTranscript).toBeTruthy()
    f.db.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET owner_dispatch_id = 'disp-followup-b',
                prior_owner_dispatch_ids = '["disp-prior-no-arch"]'
          WHERE owner_dispatch_id = 'disp-prior-no-arch'`
      )
      .run()

    const result = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-prior-no-arch' },
      { host }
    )
    expect(result).toMatchObject({ status: 'unavailable', reason: 'no_archive' })
    expect(JSON.stringify(result)).not.toContain('FOLLOWUP B TRANSCRIPT MUST NOT LEAK')
  })

  it('refuses teammate, phone, and peer-Run calls at RPC admission dispatch', async () => {
    const f = setup()
    const registry = buildRegistry([BOT_WORKER_ARCHIVE_READ_RPC_METHOD])
    const deps = { runtime: f.runtime, registry, meta: { runtimeId: 'rt-test' } }
    const req = {
      id: 'req-auth',
      authToken: 'test-token',
      method: BOT_WORKER_ARCHIVE_READ_RPC_METHOD.name,
      params: { botId: 'bot-a', dispatchId: 'disp-1' }
    }
    const isRpc = (m: RpcMethod | RpcStreamingMethod): m is RpcMethod =>
      !('streaming' in m && m.streaming)

    const teammate = await admitRpcRequest(
      deps,
      req,
      {
        callerScope: { kind: 'bot-share', botId: 'bot-a', accountId: 'acct-guest' },
        clientKind: 'runtime'
      },
      isRpc
    )
    expect('rejected' in teammate ? teammate.rejected : null).toMatchObject({
      error: { code: 'forbidden' }
    })

    const phone = await admitRpcRequest(deps, req, { callerScope: { kind: 'mobile' } }, isRpc)
    expect('rejected' in phone ? phone.rejected : null).toMatchObject({
      error: { code: 'forbidden' }
    })

    const peerRun = await admitRpcRequest(
      deps,
      {
        ...req,
        orchestrationPeerRun: {
          runId: 'peer-run-1',
          conversationId: 'peerconv_1234567890',
          label: 'Peer'
        }
      },
      {
        callerScope: { kind: 'runtime-paired', grants: [] },
        clientKind: 'runtime',
        pairedDeviceId: 'peer-dev',
        authenticatedCallerFingerprint: 'fp-peer'
      },
      isRpc
    )
    expect('rejected' in peerRun ? peerRun.rejected : null).toMatchObject({
      error: { code: 'invalid_argument' }
    })
  })
})
