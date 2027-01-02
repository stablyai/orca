import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotChatTreeHost } from '../../../../../bots/chat-tree/bot-chat-tree-host'
import { classifyBotWorkerArchiveError } from '#shared/bots/work/bot-worker-archive'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createWorkerReleaseFixture,
  type WorkerReleaseFixture
} from '../../orchestration/worker/release/worker-release.test-fixture'
import { readBotWorkerArchive } from './worker-archive-read'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { ORCHESTRATION_FEDERATION_CONTROL_METHODS } from '../../../../orchestration/legacy-remote/federation-control'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import { readFederationArchiveSnapshot } from '../../../../orchestration/db/archives/federation-archive-read-snapshot'
import type { AgentSessionRecordReader } from '../../../../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

const FIXED_NOW = Date.parse('2026-12-28T12:00:00.000Z')
const fixtures: WorkerReleaseFixture[] = []

function setup() {
  const fixture = createWorkerReleaseFixture()
  fixtures.push(fixture)
  const reader = orchestrationReader()
  const originalRead = reader.read.bind(reader)
  vi.spyOn(reader, 'read').mockImplementation(async (conn, read, args) => {
    if (read === 'federationArchiveReadSnapshot') {
      return readFederationArchiveSnapshot(
        conn,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test forwards reader args matching federationArchiveReadSnapshot.
        args as { dispatchId: string; callerFingerprint: string }
      )
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: passthrough forwards the caller's original reader read/args pair.
    return originalRead(conn, read as never, args as never)
  })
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
    createdAt: FIXED_NOW - 10_000,
    updatedAt: FIXED_NOW - 1_000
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
    chatDeleted: () => false
  } as unknown as BotChatTreeHost
}

function seedDispatch(
  f: WorkerReleaseFixture,
  args: {
    dispatchId: string
    creatorSessionId: string
    taskId: string
    title: string
    worktreeId: string
    workerState: 'succeeded' | 'ready'
    releaseState?: 'released' | 'retained' | 'not_requested'
    archive?: { kind: 'transcript_pin' | 'structured_journal'; content: string }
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
       VALUES (?, ?, ?, ?, 'Synthetic test task', ?, datetime('now'))`
    )
    .run(
      args.taskId,
      runId,
      args.title,
      args.title,
      args.workerState === 'succeeded' ? 'completed' : 'dispatched'
    )
  const dispatchStatus = args.workerState === 'succeeded' ? 'completed' : 'dispatched'
  const handle = `term_${args.dispatchId}`
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (
        id, run_id, task_id, creator_orca_session_id, assignee_handle,
        status, created_at, dispatched_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, datetime('now', '-10 minutes'), datetime('now', '-10 minutes'),
        CASE WHEN ? = 'completed' THEN datetime('now', '-1 minute') ELSE NULL END)`
    )
    .run(
      args.dispatchId,
      runId,
      args.taskId,
      args.creatorSessionId,
      handle,
      dispatchStatus,
      dispatchStatus
    )
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (
        dispatch_id, state, stage, worktree_id, agent_terminal_handle, setup_state,
        effects, residual_resources, start_options, created_at, updated_at
      ) VALUES (?, ?, 'settled', ?, ?, 'not_applicable', '[]', '[]', '{}', datetime('now', '-10 minutes'), datetime('now', '-1 minute'))`
    )
    .run(args.dispatchId, args.workerState, args.worktreeId, handle)
  const resourceId = `res_${args.dispatchId}`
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
  if (args.archive) {
    db.terminalArchives.storeWorkerTerminalArchive({
      dispatchId: args.dispatchId,
      resourceId,
      kind: args.archive.kind,
      content: args.archive.content
    })
  }
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  for (const fixture of fixtures.splice(0)) {
    fixture.db.close()
  }
  vi.restoreAllMocks()
})

describe('bots.workerArchiveRead remote and federation (#88729)', () => {
  it('reads paired-server remote_dispatches archives pinned to original execution host and refuses host mismatch', async () => {
    const f = setup()
    vi.spyOn(f.runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => {})
    const bot = makeBot('bot-a', 'folder-a')
    const host = makeHost({
      fixture: f,
      bots: [bot],
      sessionRecords: makeSessionRecords([
        { sessionId: 'sess-a', workspaceId: folderWorkspaceKey('folder-a') }
      ])
    })

    const { db } = f
    db.db
      .prepare(`INSERT OR IGNORE INTO runs (id, objective) VALUES (?, ?)`)
      .run('run_remote', 'Remote run')
    db.db
      .prepare(
        `INSERT INTO tasks (id, run_id, task_title, display_name, spec, status, created_at)
         VALUES ('task_remote', 'run_remote', 'Paired server task', 'Paired server task', 'spec', 'completed', datetime('now'))`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO remote_run_links (
          conversation_id, run_id, environment_id, server_name, peer_fingerprint, home_fingerprint, state
        ) VALUES ('conv-remote-1', 'run_remote', 'env-paired-1', 'Paired Box', 'fp-paired-1', 'fp-home-1', 'open')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (
          dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state,
          agent, creator_orca_session_id, worktree_id, created_at, updated_at, completed_at
        ) VALUES (
          'disp-remote-owned', 'conv-remote-1', 'run_remote', 'env-paired-1', 'task_remote',
          'completed', 'succeeded', 'claude', 'sess-a', 'repo::/remote/deleted',
          datetime('now', '-10 minutes'), datetime('now', '-1 minute'), datetime('now', '-1 minute')
        )`
      )
      .run()

    vi.spyOn(f.runtime.parts.orchestration, 'resolveOrchestrationWorkerServer').mockResolvedValue({
      environmentId: 'env-paired-1',
      name: 'Paired Box',
      peerFingerprint: 'fp-paired-1',
      pairingRevision: 3
    })
    const callRemote = vi
      .spyOn(f.runtime.parts.orchestration, 'callOrchestrationWorkerServer')
      .mockResolvedValue({
        runtimeEpoch: 'epoch-2',
        output: {
          dispatchId: 'disp-remote-owned',
          source: 'transcript',
          sourceIdentity: 'src-remote',
          provider: 'claude',
          transcript: {
            messages: [
              {
                id: 'rm-1',
                role: 'assistant',
                source: 'transcript',
                timestamp: null,
                blocks: [{ type: 'text', text: 'paired archive content' }]
              }
            ],
            nextCursor: 'c1',
            limited: false,
            returnedMessageCount: 1
          },
          cursor: 'c1',
          status: { worker: 'succeeded', terminal: 'exited', liveness: 'exited' },
          fallbackReason: null,
          sourceExact: true,
          contentComplete: true,
          warnings: [],
          archived: true
        }
      })

    const mismatch = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-remote-owned', expectedHostId: 'runtime:env-other' },
      { host }
    )
    expect(mismatch).toMatchObject({ status: 'unavailable', reason: 'host_mismatch' })
    expect(callRemote).not.toHaveBeenCalled()

    const ok = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-remote-owned', expectedHostId: 'runtime:env-paired-1' },
      { host }
    )
    expect(ok).toMatchObject({
      status: 'transcript',
      completeness: 'complete',
      attempt: {
        dispatchId: 'disp-remote-owned',
        worktreeId: 'repo::/remote/deleted',
        provider: 'claude'
      }
    })
    expect(callRemote).toHaveBeenCalledWith(
      'env-paired-1',
      'orchestration.federationReadArchive',
      expect.objectContaining({ dispatchId: 'disp-remote-owned' }),
      15_000,
      undefined,
      { expectedEnvironmentPairingRevision: 3 }
    )
    expect(JSON.stringify(ok)).toContain('paired archive content')
  })

  it('never writes peer epochs or falls back to live output on federated archive-only reads', async () => {
    const f = setup()
    vi.spyOn(f.runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => {})
    const bot = makeBot('bot-a', 'folder-a')
    const host = makeHost({
      fixture: f,
      bots: [bot],
      sessionRecords: makeSessionRecords([
        { sessionId: 'sess-a', workspaceId: folderWorkspaceKey('folder-a') }
      ])
    })

    seedDispatch(f, {
      dispatchId: 'disp-fed',
      creatorSessionId: 'sess-a',
      taskId: 'task-fed',
      title: 'Federated worker',
      worktreeId: 'repo::/fed/deleted',
      workerState: 'succeeded'
    })
    f.db.db
      .prepare(
        `INSERT INTO federated_dispatches (
          dispatch_id, environment_id, environment_name, peer_fingerprint, remote_runtime_epoch,
          remote_terminal_handle, remote_worktree_id
        ) VALUES ('disp-fed', 'env-fed-1', 'Fed Box', 'fp-fed-1', 'epoch-old', 'term_fed', 'repo::/fed/deleted')`
      )
      .run()

    vi.spyOn(f.runtime.parts.orchestration, 'resolveOrchestrationWorkerServer').mockResolvedValue({
      environmentId: 'env-fed-1',
      name: 'Fed Box',
      peerFingerprint: 'fp-fed-1',
      pairingRevision: 1
    })
    const callRemote = vi
      .spyOn(f.runtime.parts.orchestration, 'callOrchestrationWorkerServer')
      .mockResolvedValueOnce({
        runtimeEpoch: 'epoch-new-must-not-write',
        output: {
          dispatchId: 'disp-fed',
          source: 'terminal',
          sourceIdentity: 'live-src',
          terminal: {
            handle: 'term_fed',
            status: 'running',
            tail: ['LIVE TERMINAL OUTPUT'],
            truncated: false,
            nextCursor: null,
            returnedLineCount: 1
          },
          cursor: null,
          status: { worker: 'succeeded', terminal: 'running', liveness: 'live' },
          fallbackReason: null,
          sourceExact: true,
          contentComplete: true,
          warnings: []
        }
      })

    const rejectedLive = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-fed' },
      { host }
    )
    expect(rejectedLive).toMatchObject({ status: 'unavailable', reason: 'no_archive' })
    expect(JSON.stringify(rejectedLive)).not.toContain('LIVE TERMINAL OUTPUT')
    expect(callRemote).toHaveBeenCalledTimes(1)
    expect(f.db.federatedDispatches.getFederatedDispatch('disp-fed')?.remote_runtime_epoch).toBe(
      'epoch-old'
    )

    callRemote.mockRejectedValueOnce(new OrchestrationError('method_not_found', 'not found'))
    const legacy = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-fed' },
      { host }
    )
    expect(legacy).toMatchObject({ status: 'unavailable', reason: 'host_unsupported' })
    expect(callRemote).toHaveBeenCalledTimes(2)
    expect(callRemote.mock.calls[1]?.[1]).toBe('orchestration.federationReadArchive')
    expect(f.db.federatedDispatches.getFederatedDispatch('disp-fed')?.remote_runtime_epoch).toBe(
      'epoch-old'
    )
  })

  it('refuses frozen archive in federationReadArchive when assignee has a DeletedChats tombstone, refuses live output and wrong fingerprint', async () => {
    const f = setup()
    const readArchive = ORCHESTRATION_FEDERATION_CONTROL_METHODS.find(
      (method) => method.name === 'orchestration.federationReadArchive'
    )
    expect(readArchive).toBeDefined()
    seedDispatch(f, {
      dispatchId: 'disp-peer-arch',
      creatorSessionId: 'sess-home',
      taskId: 'task-peer-arch',
      title: 'Peer run archived worker',
      worktreeId: 'repo::/peer/deleted',
      workerState: 'succeeded',
      archive: {
        kind: 'transcript_pin',
        content: JSON.stringify({
          version: 2,
          agent: 'claude',
          processIncarnation: 'inc-peer',
          messages: [
            {
              id: 'pm-1',
              role: 'assistant',
              source: 'transcript',
              timestamp: null,
              blocks: [{ type: 'text', text: 'peer retained archive' }]
            }
          ],
          limited: false,
          warnings: []
        })
      }
    })
    f.db.db
      .prepare(`UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?`)
      .run('sess-tombstoned-1', 'disp-peer-arch')
    f.db.db
      .prepare(
        `INSERT INTO peer_mail_conversations (conversation_id, role, peer_fingerprint)
         VALUES ('conv-peer-1', 'peer', 'fp-owner-ok')`
      )
      .run()
    f.db.db
      .prepare(
        `INSERT INTO peer_runs (run_id, conversation_id, peer_fingerprint, home_run_id, home_label)
         VALUES ('run_disp-peer-arch', 'conv-peer-1', 'fp-owner-ok', 'home-run-1', 'Home Orca')`
      )
      .run()
    seedDispatch(f, {
      dispatchId: 'disp-peer-live',
      creatorSessionId: 'sess-home',
      taskId: 'task-peer-live',
      title: 'Peer run live worker',
      worktreeId: 'repo::/peer/live',
      workerState: 'ready',
      releaseState: 'not_requested'
    })
    f.db.db
      .prepare(
        `INSERT INTO peer_mail_conversations (conversation_id, role, peer_fingerprint)
         VALUES ('conv-peer-2', 'peer', 'fp-owner-ok')`
      )
      .run()
    f.db.db
      .prepare(
        `INSERT INTO peer_runs (run_id, conversation_id, peer_fingerprint, home_run_id, home_label)
         VALUES ('run_disp-peer-live', 'conv-peer-2', 'fp-owner-ok', 'home-run-1', 'Home Orca')`
      )
      .run()

    const readTerminal = vi.spyOn(f.runtime.parts.queries, 'readTerminal')
    const tombstones = new Set<string>()
    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: archive deletion check reads only deps.store.deletedChats.hasSession.
      {
        deps: { store: { deletedChats: { hasSession: (id: string) => tombstones.has(id) } } }
      } as never
    )

    const ctxFor = (fingerprint: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only runtime and authenticatedCallerFingerprint.
      ({ runtime: f.runtime, authenticatedCallerFingerprint: fingerprint }) as never

    await expect(
      readArchive!.handler({ dispatchId: 'disp-peer-arch' }, ctxFor('fp-wrong'))
    ).rejects.toMatchObject({ code: 'dispatch_not_found' })

    const archived = await readArchive!.handler(
      { dispatchId: 'disp-peer-arch' },
      ctxFor('fp-owner-ok')
    )
    expect(archived).toMatchObject({
      dispatchId: 'disp-peer-arch',
      output: { archived: true, source: 'transcript' }
    })
    expect(JSON.stringify(archived)).toContain('peer retained archive')

    tombstones.add('sess-tombstoned-1')
    await expect(
      readArchive!.handler({ dispatchId: 'disp-peer-arch' }, ctxFor('fp-owner-ok'))
    ).rejects.toMatchObject({ code: 'archive_unavailable' })

    await expect(
      readArchive!.handler({ dispatchId: 'disp-peer-live' }, ctxFor('fp-owner-ok'))
    ).rejects.toMatchObject({ code: 'archive_unavailable' })
    const livePeerErr = await readArchive!
      .handler({ dispatchId: 'disp-peer-live' }, ctxFor('fp-owner-ok'))
      .catch((error: unknown) => error)
    expect(
      livePeerErr instanceof Error
        ? classifyBotWorkerArchiveError('archive_unavailable', livePeerErr.message)
        : null
    ).toBe('still_active')
    expect(readTerminal).not.toHaveBeenCalled()

    // Attachment branch: unsettled/live attachment with no archive must classify as still_active; released keeps no_archive.
    f.db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments (
          home_run_id, dispatch_id, task_id, home_peer_fingerprint, protocol_version,
          runtime_epoch, pane_key, process_incarnation, state, stage, worktree_id, terminal_handle,
          setup_state, created_at, updated_at
        ) VALUES (
          'home-run-att', 'disp-att-live', 'task-att-live', 'fp-owner-ok', 1,
          'epoch-1', 'pane_att_live', 'pty_att:1', 'ready', 'attached', 'repo::/peer/att', 'term_att_live',
          'ready', datetime('now'), datetime('now')
        )`
      )
      .run()
    const liveAttErr = await readArchive!
      .handler({ dispatchId: 'disp-att-live' }, ctxFor('fp-owner-ok'))
      .catch((error: unknown) => error)
    expect(
      liveAttErr instanceof Error
        ? classifyBotWorkerArchiveError('archive_unavailable', liveAttErr.message)
        : null
    ).toBe('still_active')

    f.db.db
      .prepare(
        `UPDATE remote_dispatch_attachments SET stage = 'released', state = 'succeeded' WHERE dispatch_id = ?`
      )
      .run('disp-att-live')
    const releasedAttErr = await readArchive!
      .handler({ dispatchId: 'disp-att-live' }, ctxFor('fp-owner-ok'))
      .catch((error: unknown) => error)
    expect(
      releasedAttErr instanceof Error
        ? classifyBotWorkerArchiveError('archive_unavailable', releasedAttErr.message)
        : null
    ).toBe('no_archive')
  })

  it('fails closed with zero content when DeletedChats tombstone store fails to load or throws', async () => {
    const f = setup()
    const readArchive = ORCHESTRATION_FEDERATION_CONTROL_METHODS.find(
      (method) => method.name === 'orchestration.federationReadArchive'
    )
    expect(readArchive).toBeDefined()
    seedDispatch(f, {
      dispatchId: 'disp-tombstone-err',
      creatorSessionId: 'sess-home',
      taskId: 'task-tombstone-err',
      title: 'Possibly deleted worker',
      worktreeId: 'repo::/peer/maybe-deleted',
      workerState: 'succeeded',
      archive: {
        kind: 'transcript_pin',
        content: JSON.stringify({
          version: 2,
          agent: 'claude',
          processIncarnation: 'inc-secret',
          messages: [
            {
              id: 'm-secret',
              role: 'assistant',
              source: 'transcript',
              timestamp: null,
              blocks: [{ type: 'text', text: 'MUST NOT LEAK ON LOAD FAILURE' }]
            }
          ],
          limited: false,
          warnings: []
        })
      }
    })
    f.db.db
      .prepare(
        `INSERT INTO peer_mail_conversations (conversation_id, role, peer_fingerprint)
         VALUES ('conv-err', 'peer', 'fp-owner-ok')`
      )
      .run()
    f.db.db
      .prepare(
        `INSERT INTO peer_runs (run_id, conversation_id, peer_fingerprint, home_run_id, home_label)
         VALUES ('run_disp-tombstone-err', 'conv-err', 'fp-owner-ok', 'home-run-err', 'Home Orca')`
      )
      .run()
    // Ensure host cannot load (deletedChats stays unavailable).
    setStructuredAgentSessionHost(null)
    vi.spyOn(f.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockRejectedValue(
      new Error('journal corrupt')
    )
    const ctx =
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only runtime and authenticatedCallerFingerprint.
      { runtime: f.runtime, authenticatedCallerFingerprint: 'fp-owner-ok' } as never

    await expect(
      readArchive!.handler({ dispatchId: 'disp-tombstone-err' }, ctx)
    ).rejects.toMatchObject({ code: 'archive_unavailable' })

    // Also fail closed if hasSession throws.
    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deletion guard reads only deps.store.deletedChats.hasSession.
      {
        deps: {
          store: {
            deletedChats: {
              hasSession: () => {
                throw new Error('sqlite busy')
              }
            }
          }
        }
      } as never
    )
    f.db.db
      .prepare(`UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?`)
      .run('sess-maybe-deleted', 'disp-tombstone-err')
    await expect(
      readArchive!.handler({ dispatchId: 'disp-tombstone-err' }, ctx)
    ).rejects.toMatchObject({ code: 'archive_unavailable' })
  })

  it('refuses prior-owner v3 mutable references, reads exited retained-pane archives, and uses dispatch status without a worker row', async () => {
    const f = setup()
    vi.spyOn(f.runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => {})
    const bot = makeBot('bot-a', 'folder-a')
    const host = makeHost({
      fixture: f,
      bots: [bot],
      sessionRecords: makeSessionRecords([
        { sessionId: 'sess-a', workspaceId: folderWorkspaceKey('folder-a') }
      ])
    })
    const readArchive = ORCHESTRATION_FEDERATION_CONTROL_METHODS.find(
      (method) => method.name === 'orchestration.federationReadArchive'
    )
    expect(readArchive).toBeDefined()
    const ctx =
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only runtime and authenticatedCallerFingerprint.
      { runtime: f.runtime, authenticatedCallerFingerprint: 'fp-owner-ok' } as never

    // 1. Prior owner with v3 mutable reference must refuse without reading follow-up's session (5121853588).
    const v3Ref = JSON.stringify({
      version: 3,
      kind: 'structured_journal',
      agent: 'claude',
      sessionId: 'sess-followup-secret',
      processIncarnation: 'structured:sess-followup-secret'
    })
    seedDispatch(f, {
      dispatchId: 'disp-prior-v3',
      creatorSessionId: 'sess-a',
      taskId: 'task-prior-v3',
      title: 'Prior owner v3 ref',
      worktreeId: 'repo::/wt/prior-v3',
      workerState: 'succeeded',
      releaseState: 'retained',
      archive: { kind: 'structured_journal', content: v3Ref }
    })
    f.db.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET owner_dispatch_id = 'disp-followup-v3',
                prior_owner_dispatch_ids = '["disp-prior-v3"]'
          WHERE owner_dispatch_id = 'disp-prior-v3'`
      )
      .run()
    const historySpy = vi.fn(async () => ({
      ok: true,
      page: {
        items: [
          {
            itemId: 'b-msg',
            revision: 1,
            sequence: 0,
            observedAt: 1,
            body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'LEAK_B' }] }
          }
        ],
        hasOlder: false
      }
    }))
    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checks deletion guard and would expose LEAK_B if v3 reference is followed.
      {
        deps: {
          store: {
            deletedChats: { hasSession: () => false },
            getConversation: () => ({ sessionId: 'sess-followup-secret' })
          }
        },
        history: historySpy
      } as never
    )
    const localPrior = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-prior-v3' },
      { host }
    )
    expect(localPrior).toMatchObject({ status: 'unavailable', reason: 'no_archive' })
    expect(historySpy).not.toHaveBeenCalled()

    f.db.db
      .prepare(
        `INSERT INTO peer_mail_conversations (conversation_id, role, peer_fingerprint)
         VALUES ('conv-v3', 'peer', 'fp-owner-ok')`
      )
      .run()
    f.db.db
      .prepare(
        `INSERT INTO peer_runs (run_id, conversation_id, peer_fingerprint, home_run_id, home_label)
         VALUES ('run_disp-prior-v3', 'conv-v3', 'fp-owner-ok', 'home-run-v3', 'Home Orca')`
      )
      .run()
    const fedPriorErr = await readArchive!
      .handler({ dispatchId: 'disp-prior-v3' }, ctx)
      .catch((error: unknown) => error)
    expect(
      fedPriorErr instanceof Error
        ? classifyBotWorkerArchiveError('archive_unavailable', fedPriorErr.message)
        : null
    ).toBe('no_archive')
    expect(historySpy).not.toHaveBeenCalled()

    // 2. Settled federated worker retaining its pane while exited serves its frozen archive (5121853584).
    seedDispatch(f, {
      dispatchId: 'disp-fed-exited-pane',
      creatorSessionId: 'sess-a',
      taskId: 'task-fed-exited-pane',
      title: 'Exited with retained pane',
      worktreeId: 'repo::/wt/exited-pane',
      workerState: 'succeeded',
      releaseState: 'not_requested',
      archive: {
        kind: 'transcript_pin',
        content: JSON.stringify({
          version: 2,
          agent: 'claude',
          processIncarnation: 'inc-exited',
          messages: [
            {
              id: 'ex-1',
              role: 'assistant',
              source: 'transcript',
              timestamp: null,
              blocks: [{ type: 'text', text: 'retained after exit' }]
            }
          ],
          limited: false,
          warnings: []
        })
      }
    })
    f.db.db
      .prepare(
        `INSERT INTO peer_mail_conversations (conversation_id, role, peer_fingerprint)
         VALUES ('conv-exited', 'peer', 'fp-owner-ok')`
      )
      .run()
    f.db.db
      .prepare(
        `INSERT INTO peer_runs (run_id, conversation_id, peer_fingerprint, home_run_id, home_label)
         VALUES ('run_disp-fed-exited-pane', 'conv-exited', 'fp-owner-ok', 'home-run-exited', 'Home Orca')`
      )
      .run()
    vi.spyOn(f.runtime.parts.records, 'getLiveTerminalPaneKey').mockReturnValue(
      'pane_disp-fed-exited-pane'
    )
    vi.spyOn(f.runtime.parts.queries, 'showTerminal').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observation only checks terminal presence on exited verdict.
      { connected: true, orphaned: false } as never
    )
    vi.spyOn(f.runtime.parts.records, 'getTerminalPaneKey').mockReturnValue(
      'pane_disp-fed-exited-pane'
    )
    const exitedRow = f.db.workerTerminals.getWorkerTerminalResourceByOwner('disp-fed-exited-pane')!
    f.db.db
      .prepare(
        `UPDATE dispatch_contexts SET assignee_handle = ?, assignee_pane_key = ?, process_incarnation = ? WHERE id = ?`
      )
      .run(
        exitedRow.terminal_handle,
        exitedRow.pane_key,
        exitedRow.process_incarnation,
        'disp-fed-exited-pane'
      )
    vi.spyOn(f.runtime.parts.records, 'getTerminalProcessIncarnation').mockReturnValue(
      exitedRow.process_incarnation
    )
    vi.spyOn(f.runtime.parts.registry, 'getTerminalLivenessVerdict').mockReturnValue({
      status: 'exited'
    })
    const exitedResult = await readArchive!.handler({ dispatchId: 'disp-fed-exited-pane' }, ctx)
    expect(exitedResult).toMatchObject({
      dispatchId: 'disp-fed-exited-pane',
      output: { archived: true, source: 'transcript' }
    })

    // 3. Context-only dispatches (no worker_dispatches row) use dispatch.status (5121853593).
    f.db.db
      .prepare(`INSERT OR IGNORE INTO runs (id, objective) VALUES ('run_ctx_only', 'Ctx')`)
      .run()
    f.db.db
      .prepare(
        `INSERT INTO tasks (id, run_id, task_title, display_name, spec, status, created_at)
         VALUES ('task_ctx_done', 'run_ctx_only', 'Ctx done', 'Ctx done', 'spec', 'completed', datetime('now'))`
      )
      .run()
    f.db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, creator_orca_session_id, assignee_handle, status, created_at)
         VALUES ('disp-ctx-done', 'run_ctx_only', 'task_ctx_done', 'sess-a', 'term_ctx', 'completed', datetime('now'))`
      )
      .run()
    f.db.db
      .prepare(
        `INSERT INTO peer_mail_conversations (conversation_id, role, peer_fingerprint)
         VALUES ('conv-ctx', 'peer', 'fp-owner-ok')`
      )
      .run()
    f.db.db
      .prepare(
        `INSERT INTO peer_runs (run_id, conversation_id, peer_fingerprint, home_run_id, home_label)
         VALUES ('run_ctx_only', 'conv-ctx', 'fp-owner-ok', 'home-run-ctx', 'Home Orca')`
      )
      .run()
    const localCtxDone = await readBotWorkerArchive(
      f.runtime,
      { botId: 'bot-a', dispatchId: 'disp-ctx-done' },
      { host }
    )
    expect(localCtxDone).toMatchObject({ status: 'unavailable', reason: 'no_archive' })
    const fedCtxDoneErr = await readArchive!
      .handler({ dispatchId: 'disp-ctx-done' }, ctx)
      .catch((error: unknown) => error)
    expect(
      fedCtxDoneErr instanceof Error
        ? classifyBotWorkerArchiveError('archive_unavailable', fedCtxDoneErr.message)
        : null
    ).toBe('no_archive')
  })
})
