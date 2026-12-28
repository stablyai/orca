import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { handleOrchestrationRead } from '../../../../orchestration/db/reader-worker/orchestration-reader-entry'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import { ORCHESTRATION_FEDERATION_CONTROL_METHODS } from '../../../../orchestration/legacy-remote/federation-control'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_REVEAL_METHODS } from '../../structured-sessions/conversation/structured-agent-session-reveal'
import { createWorkerReleaseFixture } from '../../orchestration/worker/release/worker-release.test-fixture'

const tempDirs: string[] = []
const dbs: OrchestrationDb[] = []

function openFileDb(): { db: OrchestrationDb; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'orca-archive-boundaries-'))
  tempDirs.push(dir)
  const path = join(dir, 'orchestration.db')
  const db = new OrchestrationDb(path)
  dbs.push(db)
  return { db, path }
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('worker archive execution boundaries (#88729)', () => {
  it('persists durable worktree_instance_id for created, reused external, and federated custody rows', () => {
    const { db } = openFileDb()
    db.db.prepare(`INSERT INTO runs (id, objective) VALUES ('run-custody', 'Custody test')`).run()
    const seedTaskAndDispatch = (id: string) => {
      db.db
        .prepare(
          `INSERT INTO tasks (id, run_id, task_title, display_name, spec, status)
           VALUES (?, 'run-custody', ?, ?, 'spec', 'dispatched')`
        )
        .run(`task-${id}`, id, id)
      db.db
        .prepare(
          `INSERT INTO dispatch_contexts (id, run_id, task_id, creator_orca_session_id, status)
           VALUES (?, 'run-custody', ?, 'sess-creator', 'pending')`
        )
        .run(id, `task-${id}`)
      db.db
        .prepare(
          `INSERT INTO worker_dispatches (dispatch_id, state, stage, setup_state, effects, residual_resources, start_options)
           VALUES (?, 'starting', 'accepted', 'not_applicable', '[]', '[]', '{}')`
        )
        .run(id)
    }

    seedTaskAndDispatch('disp-created')
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: 'disp-created',
      handle: 'term-created',
      paneKey: 'pane-created',
      processIncarnation: 'pty-c:1',
      worktreeId: 'repo::/wt/created',
      worktreeInstanceId: 'inst-created',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })
    expect(
      db.workerTerminals.getWorkerTerminalResourceByOwner('disp-created')?.worktree_instance_id
    ).toBe('inst-created')

    seedTaskAndDispatch('disp-external')
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: 'disp-external',
      handle: 'term-external',
      paneKey: 'pane-external',
      processIncarnation: 'pty-e:1',
      worktreeId: 'repo::/wt/external',
      worktreeInstanceId: 'inst-external',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'external'
    })
    expect(
      db.workerTerminals.getWorkerTerminalResourceByOwner('disp-external')?.worktree_instance_id
    ).toBe('inst-external')

    db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments (
          home_run_id, dispatch_id, task_id, home_peer_fingerprint, protocol_version,
          runtime_epoch, capability_hash, state, stage, setup_state, effects, residual_resources, depth
        ) VALUES (
          'home-run-1', 'disp-fed-attach', 'task-fed-attach', 'fp-home-fed', 1,
          'epoch-fed', 'cap-fed', 'starting', 'accepted', 'not_applicable', '[]', '[]', 1
        )`
      )
      .run()
    db.remoteAuthority.prepareRemoteAttachmentAuthority({
      dispatchId: 'disp-fed-attach',
      paneKey: 'pane-fed',
      processIncarnation: 'pty-f:1',
      worktreeId: 'repo::/wt/fed',
      worktreeInstanceId: 'inst-fed',
      terminalHandle: 'term-fed',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'external'
    })
    expect(
      db.workerTerminals.getWorkerTerminalResourceByOwner('disp-fed-attach')?.worktree_instance_id
    ).toBe('inst-fed')
  })

  it('serves v3 structured_journal archive via reader snapshot with zero main-thread SQLite SELECTs', async () => {
    const f = createWorkerReleaseFixture()
    const { db, path } = openFileDb()
    f.db.close()
    f.db = db
    vi.spyOn(f.runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue(db)

    db.db
      .prepare(
        `INSERT INTO peer_mail_conversations (conversation_id, role, peer_fingerprint)
         VALUES ('conv-v3', 'peer', 'fp-v3-owner')`
      )
      .run()
    db.db.prepare(`INSERT INTO runs (id, objective) VALUES ('run-v3', 'v3 journal')`).run()
    db.db
      .prepare(
        `INSERT INTO peer_runs (run_id, conversation_id, peer_fingerprint, home_run_id, home_label)
         VALUES ('run-v3', 'conv-v3', 'fp-v3-owner', 'home-v3', 'Home Orca')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO tasks (id, run_id, task_title, display_name, spec, status)
         VALUES ('task-v3', 'run-v3', 'v3 task', 'v3 task', 'spec', 'completed')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, creator_orca_session_id, assignee_handle, status)
         VALUES ('disp-v3', 'run-v3', 'task-v3', 'sess-home', 'struct-v3', 'completed')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, agent_terminal_handle, setup_state, effects, residual_resources, start_options)
         VALUES ('disp-v3', 'succeeded', 'settled', 'repo::/wt/v3', 'struct-v3', 'not_applicable', '[]', '[]', '{}')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (
          id, origin_dispatch_id, owner_dispatch_id, worktree_id, worktree_instance_id,
          terminal_handle, pane_key, process_incarnation, host_scope, ownership_state, release_state
        ) VALUES (
          'res-v3', 'disp-v3', 'disp-v3', 'repo::/wt/v3', 'inst-v3',
          'struct-v3', 'pane-v3', 'structured:sess-v3', '{"kind":"local","hostId":"local"}', 'released', 'released'
        )`
      )
      .run()
    db.terminalArchives.storeWorkerTerminalArchive({
      dispatchId: 'disp-v3',
      resourceId: 'res-v3',
      kind: 'structured_journal',
      content: JSON.stringify({
        version: 3,
        agent: 'claude',
        sessionId: 'sess-v3'
      })
    })

    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test installs minimal structured host covering deletedChats and journal read.
      {
        deps: {
          store: {
            deletedChats: { hasSession: () => false },
            getRecord: (id: string) =>
              id === 'sess-v3'
                ? {
                    sessionId: 'sess-v3',
                    provider: 'claude',
                    location: { executionHostId: 'local', workspaceId: 'repo::/wt/v3' },
                    clearedTo: undefined
                  }
                : null,
            getConversation: () => null,
            getLineage: () => ({ rootSessionId: 'sess-v3', sessionIds: ['sess-v3'] })
          },
          journal: {
            readPage: async () => ({
              items: [
                {
                  id: 'item-1',
                  kind: 'assistant_text',
                  text: 'v3 journal off main',
                  createdAt: 1
                }
              ],
              nextCursor: null,
              hasMore: false
            })
          }
        }
      } as never
    )

    // Execute reader snapshot through the real reader-entry protocol handler (off main).
    const readSpy = vi
      .spyOn(orchestrationReader(), 'read')
      .mockImplementation(async (_db, read, args) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes the real reader request envelope straight to handleOrchestrationRead.
        const response = handleOrchestrationRead({ id: 1, path, read, args } as never)
        if (!response.ok) {
          throw new Error(response.error)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handleOrchestrationRead returns the value matching the requested read.
        return response.value as never
      })
    const mainWorkerRead = vi.spyOn(db.workerDispatches, 'getWorkerDispatch')
    const mainDispatchRead = vi.spyOn(db.dispatches, 'getDispatchContextById')
    const mainResourceRead = vi.spyOn(db.workerTerminals, 'getWorkerTerminalResourceByOwner')
    const mainArchiveRead = vi.spyOn(db.terminalArchives, 'getWorkerTerminalArchive')

    const readArchive = ORCHESTRATION_FEDERATION_CONTROL_METHODS.find(
      (method) => method.name === 'orchestration.federationReadArchive'
    )!
    await expect(
      readArchive.handler(
        { dispatchId: 'disp-v3' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only runtime and authenticatedCallerFingerprint.
        { runtime: f.runtime, authenticatedCallerFingerprint: 'fp-v3-owner' } as never
      )
    ).rejects.toMatchObject({ code: 'archive_unavailable' })

    expect(readSpy).toHaveBeenCalledWith(db, 'federationArchiveReadSnapshot', {
      dispatchId: 'disp-v3',
      callerFingerprint: 'fp-v3-owner'
    })
    expect(mainWorkerRead).not.toHaveBeenCalled()
    expect(mainDispatchRead).not.toHaveBeenCalled()
    expect(mainResourceRead).not.toHaveBeenCalled()
    expect(mainArchiveRead).not.toHaveBeenCalled()
  })

  it('refuses agentSession.reveal before publishing a tab when expectedWorktreeInstanceId mismatches', async () => {
    const f = createWorkerReleaseFixture()
    dbs.push(f.db)
    const publishTab = vi.fn()
    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host covers revealSession and getConversation before tab publication.
      {
        reads: {
          sessionAgent: () => 'claude',
          revealSession: async () => ({
            sessionId: 'sess-reveal-1',
            workspaceId: 'repo::/wt/reused',
            agent: 'claude',
            readable: true
          })
        },
        deps: {
          store: {
            getConversation: () => ({
              sessionId: 'sess-reveal-1',
              provider: 'claude',
              location: { executionHostId: 'local', workspaceId: 'repo::/wt/reused' }
            })
          }
        }
      } as never
    )
    vi.spyOn(
      f.runtime.parts.chats,
      'prepareStructuredAgentSessionRevealWorkspace'
    ).mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reveal handler calls only current/check/release on workspace handle.
      { current: () => true, check: () => {}, release: () => {} } as never
    )
    vi.spyOn(f.runtime.parts.chats, 'publishStructuredAgentSessionTab').mockImplementation(
      publishTab
    )
    vi.spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reveal guard reads only instanceId.
      { id: 'repo::/wt/reused', instanceId: 'inst-replacement' } as never
    )

    const revealMethod = STRUCTURED_AGENT_SESSION_REVEAL_METHODS[0]!
    const reply = await revealMethod.handler(
      { sessionId: 'sess-reveal-1', expectedWorktreeInstanceId: 'inst-original' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes minimal local owner context for reveal handler.
      {
        runtime: f.runtime,
        caller: { kind: 'local' },
        callerScope: { kind: 'owner' },
        capabilities: new Set(['structured-agent-session.v1'])
      } as never
    )

    expect(reply).toMatchObject({ ok: false })
    expect(publishTab).not.toHaveBeenCalled()
  })
})
