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
import { WorkspaceAgentSessionResume } from '../../../../session-lifecycle/projection/resume-agent-session-in-workspace'
import { AgentSessionResumeClaims } from '../../../../session-lifecycle/projection/agent-session-resume-claims'
import { openClosedWorkerTerminal } from '../../orchestration/worker/follow-up/closed-worker-terminal'
import { ORCHESTRATION_CALLER_METHODS } from '../../orchestration/caller-show'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { mapRuntimeError } from '../../../responses/rpc-response'
import { OwnedMobileTerminals } from '../../../../terminal/launch/owned-mobile-terminals'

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

  it.each([58, 59])(
    'adds missing worktree_instance_id on open for v%i-stamped DBs while keeping existing rows NULL',
    (stamp) => {
      const { db: seeded, path } = openFileDb()
      seeded.db.prepare(`INSERT INTO runs (id, objective) VALUES ('run-mig', 'Mig')`).run()
      seeded.db
        .prepare(
          `INSERT INTO tasks (id, run_id, task_title, display_name, spec, status)
           VALUES ('task-mig', 'run-mig', 'Mig', 'Mig', 'spec', 'completed')`
        )
        .run()
      seeded.db
        .prepare(
          `INSERT INTO dispatch_contexts (id, run_id, task_id, creator_orca_session_id, status)
           VALUES ('disp-mig', 'run-mig', 'task-mig', 'sess-creator', 'completed')`
        )
        .run()
      seeded.db
        .prepare(
          `INSERT INTO worker_terminal_resources (
            id, origin_dispatch_id, owner_dispatch_id, worktree_id, worktree_instance_id,
            terminal_handle, pane_key, process_incarnation, host_scope, ownership_state, release_state
          ) VALUES (
            'res-mig', 'disp-mig', 'disp-mig', 'repo::/wt/mig', 'inst-before-drop',
            'term-mig', 'pane-mig', 'pty-m:1', '{"kind":"local","hostId":"local"}', 'released', 'released'
          )`
        )
        .run()
      seeded.db.exec('ALTER TABLE worker_terminal_resources DROP COLUMN worktree_instance_id')
      seeded.db.pragma(`user_version = ${stamp}`)
      dbs.pop()?.close()

      const reopened = new OrchestrationDb(path)
      dbs.push(reopened)
      const row = reopened.workerTerminals.getWorkerTerminalResourceByOwner('disp-mig')
      expect(row?.worktree_id).toBe('repo::/wt/mig')
      expect(row?.worktree_instance_id).toBeNull()
    }
  )

  it('serves v3 remote attachment structured_journal archive via reader snapshot with zero main-thread SQLite SELECTs', async () => {
    const f = createWorkerReleaseFixture()
    const { db, path } = openFileDb()
    f.db.close()
    f.db = db
    vi.spyOn(f.runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue(db)

    const handle = 'structworker_v3_attach'
    const sessionId = 'sess-att-v3'
    db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments (
          home_run_id, dispatch_id, task_id, home_peer_fingerprint, protocol_version,
          runtime_epoch, capability_hash, pane_key, process_incarnation,
          state, stage, worktree_id, terminal_handle, setup_state, effects, residual_resources, depth
        ) VALUES (
          'home-v3', 'disp-v3', 'task-v3', 'fp-v3-owner', 1,
          'epoch-v3', 'cap-v3', 'pane-v3', ?,
          'succeeded', 'released', 'repo::/wt/v3', ?, 'not_applicable', '[]', '[]', 1
        )`
      )
      .run(`structured:${sessionId}`, handle)
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (
          id, origin_dispatch_id, owner_dispatch_id, worktree_id, worktree_instance_id,
          terminal_handle, pane_key, process_incarnation, host_scope, ownership_state, release_state
        ) VALUES (
          'res-v3', 'disp-v3', 'disp-v3', 'repo::/wt/v3', 'inst-v3',
          ?, 'pane-v3', ?, '{"kind":"local","hostId":"local"}', 'released', 'released'
        )`
      )
      .run(handle, `structured:${sessionId}`)
    db.terminalArchives.storeWorkerTerminalArchive({
      dispatchId: 'disp-v3',
      resourceId: 'res-v3',
      kind: 'structured_journal',
      content: JSON.stringify({
        version: 3,
        agent: 'claude',
        sessionId
      })
    })

    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test installs minimal structured host covering deletedChats, record lookup, and history read.
      {
        history: async () => ({
          ok: true,
          page: {
            items: [
              {
                itemId: 'item-1',
                revision: 1,
                sequence: 1,
                observedAt: 1,
                body: {
                  kind: 'message',
                  role: 'assistant',
                  blocks: [{ type: 'text', text: 'v3 journal off main' }]
                }
              }
            ],
            hasOlder: false,
            oldestCursor: null
          }
        }),
        deps: {
          store: {
            deletedChats: { hasSession: () => false },
            getConversation: (id: string) =>
              id === sessionId
                ? {
                    sessionId,
                    provider: 'claude',
                    location: { executionHostId: 'local', workspaceId: 'repo::/wt/v3' },
                    clearedTo: undefined
                  }
                : null,
            listConversations: () => [
              {
                sessionId,
                provider: 'claude',
                location: { executionHostId: 'local', workspaceId: 'repo::/wt/v3' },
                clearedTo: undefined
              }
            ],
            getVisibleSessionTabIndex: () => new Map()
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
    const mainPrepare = vi.spyOn(db.db, 'prepare')

    const readArchive = ORCHESTRATION_FEDERATION_CONTROL_METHODS.find(
      (method) => method.name === 'orchestration.federationReadArchive'
    )!
    const reply = await readArchive.handler(
      { dispatchId: 'disp-v3' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only runtime and authenticatedCallerFingerprint.
      { runtime: f.runtime, authenticatedCallerFingerprint: 'fp-v3-owner' } as never
    )

    expect(reply).toMatchObject({
      dispatchId: 'disp-v3',
      output: { archived: true, source: 'transcript' }
    })
    expect(JSON.stringify(reply)).toContain('v3 journal off main')
    expect(readSpy).toHaveBeenCalledWith(db, 'federationArchiveReadSnapshot', {
      dispatchId: 'disp-v3',
      callerFingerprint: 'fp-v3-owner'
    })
    expect(mainWorkerRead).not.toHaveBeenCalled()
    expect(mainDispatchRead).not.toHaveBeenCalled()
    expect(mainResourceRead).not.toHaveBeenCalled()
    expect(mainArchiveRead).not.toHaveBeenCalled()
    expect(mainPrepare).not.toHaveBeenCalled()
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

  it('refuses closed-worker reopen when checkout swaps inside resolveLaunchScope and spawns on original instance', async () => {
    const f = createWorkerReleaseFixture()
    const { db } = openFileDb()
    f.db.close()
    f.db = db
    const createdAt = '2026-12-28 12:00:00'
    db.db.prepare(`INSERT INTO runs (id, objective) VALUES ('run-swap', 'Swap test')`).run()
    db.db
      .prepare(
        `INSERT INTO tasks (id, run_id, task_title, display_name, spec, status)
         VALUES ('task-swap', 'run-swap', 'Swap', 'Swap', 'spec', 'completed')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, creator_orca_session_id, assignee_handle, status)
         VALUES ('disp-swap', 'run-swap', 'task-swap', 'sess-home', 'term-swap', 'completed')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, agent_terminal_handle, setup_state, effects, residual_resources, start_options)
         VALUES ('disp-swap', 'succeeded', 'settled', 'repo::/wt/swap', 'term-swap', 'not_applicable', '[]', '[]', '{}')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (
          id, origin_dispatch_id, owner_dispatch_id, worktree_id, worktree_instance_id,
          terminal_handle, pane_key, process_incarnation, host_scope, ownership_state, release_state,
          created_at, resume_session
        ) VALUES (
          'res-swap', 'disp-swap', 'disp-swap', 'repo::/wt/swap', 'inst-original',
          'term-swap', 'pane-swap', 'pty-swap:1', '{"kind":"local","hostId":"local"}', 'released', 'released',
          ?, ?
        )`
      )
      .run(
        createdAt,
        JSON.stringify({
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'sess-swap-1' },
          connectionId: null
        })
      )

    let activeInstanceId = 'inst-original'
    let swapOnResolve = true
    const createTerminal = vi.fn().mockImplementation(async () => ({
      tab: {
        status: 'ready',
        ptyId: 'pty-reopened-1',
        terminal: 'term-reopened-orig',
        parentTabId: 'tab-1',
        leafId: '00000000-0000-4000-8000-000000000001'
      }
    }))
    const resume = new WorkspaceAgentSessionResume({
      claims: new AgentSessionResumeClaims({
        reported: () => false,
        watchExit: () => () => {}
      }),
      resolveLaunchScope: async () => {
        if (swapOnResolve) {
          activeInstanceId = 'inst-replacement'
        }
        return {
          id: 'repo::/wt/swap',
          path: '/wt/swap',
          connectionId: null,
          repo: null,
          folderWorkspace: null,
          instanceId: activeInstanceId,
          createdAt: Date.parse('2026-12-28T12:00:00.250Z')
        }
      },
      isLiveInAnotherPane: async () => false,
      getSession: () => null,
      isPaneOwnedRecord: () => true,
      resolveResumeCommand: () => ({
        command: 'claude --resume sess-swap-1',
        env: {},
        startupCommandDelivery: undefined,
        launchConfig: undefined,
        launchAgent: 'claude',
        launchRuntime: undefined,
        resumeProviderSession: { key: 'session_id', id: 'sess-swap-1' }
      }),
      claimSleepRecord: async () => true,
      createTerminal
    })

    vi.spyOn(f.runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue(db)
    vi.spyOn(f.runtime.parts.records, 'getLiveTerminalPaneKey').mockReturnValue(null)
    vi.spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace').mockImplementation(
      async () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checkout guard reads only id, instanceId, and createdAt.
        ({
          id: 'repo::/wt/swap',
          instanceId: activeInstanceId,
          createdAt: Date.parse('2026-12-28T12:00:00.250Z')
        }) as never
    )
    const resumeSpy = vi
      .spyOn(f.runtime.parts.mobileTerminals, 'resumeAgentSessionInWorkspace')
      .mockImplementation((worktreeId, request) => resume.resume(worktreeId, request))

    // Swap occurs inside resolveLaunchScope after both pre-reopen checks pass.
    let thrown: unknown
    try {
      await openClosedWorkerTerminal(f.runtime, db, 'term-swap')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toMatchObject({
      code: 'checkout_identity_changed',
      data: { effectsApplied: false }
    })
    expect(mapRuntimeError('req-swap', { runtimeId: 'rt-test' }, thrown)).toMatchObject({
      ok: false,
      error: {
        code: 'checkout_identity_changed',
        data: { effectsApplied: false }
      }
    })
    expect(resumeSpy).toHaveBeenCalledTimes(1)
    expect(createTerminal).not.toHaveBeenCalled()

    // With the original instance still present, spawn proceeds and carries expectedCheckout.
    activeInstanceId = 'inst-original'
    swapOnResolve = false
    const reopened = await openClosedWorkerTerminal(f.runtime, db, 'term-swap')
    expect(reopened).toEqual({ kind: 'terminal', handle: 'term-reopened-orig' })
    expect(createTerminal).toHaveBeenCalledTimes(1)
    expect(createTerminal).toHaveBeenCalledWith(
      'repo::/wt/swap',
      expect.objectContaining({
        expectedCheckout: {
          recordedInstanceId: 'inst-original',
          recordedCreatedAt: createdAt
        }
      })
    )
  })

  it('refuses spawn at OwnedMobileTerminals boundary when checkout swaps before createTerminal', async () => {
    const createTerminal = vi.fn()
    const owned = new OwnedMobileTerminals(
      {
        resolveLaunchScope: async () => ({
          id: 'repo::/wt/swap-owned',
          path: '/wt/swap-owned',
          connectionId: null,
          repo: null,
          folderWorkspace: null,
          instanceId: 'inst-replacement',
          createdAt: Date.parse('2026-12-28T12:00:00.250Z')
        }),
        createTerminal,
        dedupeCreate: async (_id, _sel, _mut, _owner, fn) =>
          fn('id:repo::/wt/swap-owned', undefined),
        getLivePty: () => null,
        registerPty: () => {
          throw new Error('should not register')
        },
        paneOfPty: () => {
          throw new Error('should not inspect pane')
        },
        getManualTitle: () => null,
        getOrphanStopHost: () => {
          throw new Error('should not stop')
        }
      },
      {
        mainStoresLayout: () => false,
        getSnapshot: () => undefined,
        storeSnapshot: (_id, snapshot) => snapshot,
        publish: () => {
          throw new Error('should not publish')
        },
        getWorkspaceSession: () => null
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused before activation.
      {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused before saved tab update.
      {} as never
    )

    await expect(
      owned.create('repo::/wt/swap-owned', false, undefined, {
        expectedCheckout: {
          recordedInstanceId: 'inst-original',
          recordedCreatedAt: '2026-12-28 12:00:00'
        }
      })
    ).rejects.toThrow('checkout_identity_changed')
    expect(createTerminal).not.toHaveBeenCalled()
  })

  it('rejects real orchestration.partyOpen with checkout_identity_changed on both isOriginalCheckout checks instead of returning stale exact', async () => {
    const partyOpen = ORCHESTRATION_CALLER_METHODS.find(
      (method) => method.name === 'orchestration.partyOpen'
    )
    expect(partyOpen).toBeDefined()
    const f = createWorkerReleaseFixture()
    const { db } = openFileDb()
    f.db.close()
    f.db = db
    const createdAt = '2026-12-28 12:00:00'
    db.db.prepare(`INSERT INTO runs (id, objective) VALUES ('run-po', 'PartyOpen test')`).run()
    db.db
      .prepare(
        `INSERT INTO tasks (id, run_id, task_title, display_name, spec, status)
         VALUES ('task-po', 'run-po', 'PO', 'PO', 'spec', 'completed')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, creator_orca_session_id, assignee_handle, status)
         VALUES ('disp-po', 'run-po', 'task-po', 'sess-home', 'term-po', 'completed')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, agent_terminal_handle, setup_state, effects, residual_resources, start_options)
         VALUES ('disp-po', 'succeeded', 'settled', 'repo::/wt/po', 'term-po', 'not_applicable', '[]', '[]', '{}')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (
          id, origin_dispatch_id, owner_dispatch_id, worktree_id, worktree_instance_id,
          terminal_handle, pane_key, process_incarnation, host_scope, ownership_state, release_state,
          created_at, resume_session
        ) VALUES (
          'res-po', 'disp-po', 'disp-po', 'repo::/wt/po', 'inst-original',
          'term-po', 'pane-po', 'pty-po:1', '{"kind":"local","hostId":"local"}', 'released', 'released',
          ?, ?
        )`
      )
      .run(
        createdAt,
        JSON.stringify({
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'sess-po-1' },
          connectionId: null
        })
      )
    vi.spyOn(f.runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue(db)
    vi.spyOn(f.runtime.parts.records, 'getLiveTerminalPaneKey').mockReturnValue(null)
    vi.spyOn(f.runtime.parts.records, 'getTerminalPaneKey').mockReturnValue(null)
    vi.spyOn(f.runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    const resumeSpy = vi
      .spyOn(f.runtime.parts.mobileTerminals, 'resumeAgentSessionInWorkspace')
      .mockResolvedValue({
        ok: true,
        handle: 'term-po-reopened',
        paneKey: 'pane-po-reopened',
        ptyId: 'pty-po-reopened'
      })
    const showWorkspace = vi.spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes minimal local RpcContext consumed by partyOpen handler.
    const ctx = {
      runtime: f.runtime,
      caller: { kind: 'local' }
    } as never
    const params = { address: 'dispatch:disp-po', messageIds: [] }
    const ws = (instanceId: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checkout guard reads only id, instanceId, and createdAt.
      ({
        id: 'repo::/wt/po',
        instanceId,
        createdAt: Date.parse('2026-12-28T12:00:00.250Z')
      }) as never

    // First isOriginalCheckout (closed-worker-terminal.ts:55) rejects after locateParty saw exact.
    showWorkspace
      .mockResolvedValueOnce(ws('inst-original'))
      .mockResolvedValueOnce(ws('inst-swap-1'))
    let firstErr: unknown
    try {
      await partyOpen!.handler(params, ctx)
    } catch (error) {
      firstErr = error
    }
    expect(firstErr).toMatchObject({
      code: 'checkout_identity_changed',
      data: { effectsApplied: false }
    })
    expect(mapRuntimeError('req-po-1', { runtimeId: 'rt-test' }, firstErr)).toMatchObject({
      ok: false,
      error: { code: 'checkout_identity_changed', data: { effectsApplied: false } }
    })
    expect(resumeSpy).not.toHaveBeenCalled()

    // Second isOriginalCheckout (closed-worker-terminal.ts:67) rejects after lookup yields.
    showWorkspace
      .mockResolvedValueOnce(ws('inst-original'))
      .mockResolvedValueOnce(ws('inst-original'))
      .mockResolvedValueOnce(ws('inst-swap-2'))
    let secondErr: unknown
    try {
      await partyOpen!.handler(params, ctx)
    } catch (error) {
      secondErr = error
    }
    expect(secondErr).toMatchObject({
      code: 'checkout_identity_changed',
      data: { effectsApplied: false }
    })
    expect(mapRuntimeError('req-po-2', { runtimeId: 'rt-test' }, secondErr)).toMatchObject({
      ok: false,
      error: { code: 'checkout_identity_changed', data: { effectsApplied: false } }
    })
    expect(resumeSpy).not.toHaveBeenCalled()

    // Earlier uncertain reopen failure keeps uncertain state: later swap must NOT claim effectsApplied=false.
    showWorkspace
      .mockResolvedValueOnce(ws('inst-original'))
      .mockResolvedValueOnce(ws('inst-original'))
      .mockResolvedValueOnce(ws('inst-original'))
    resumeSpy.mockRejectedValueOnce(new OrchestrationError('worker_reopen_failed', 'Ambiguous'))
    await expect(partyOpen!.handler(params, ctx)).rejects.toMatchObject({
      code: 'worker_reopen_failed'
    })
    showWorkspace
      .mockResolvedValueOnce(ws('inst-original'))
      .mockResolvedValueOnce(ws('inst-swap-3'))
    let uncertainErr: unknown
    try {
      await partyOpen!.handler(params, ctx)
    } catch (error) {
      uncertainErr = error
    }
    expect(uncertainErr).toMatchObject({ code: 'checkout_identity_changed' })
    expect(mapRuntimeError('req-po-3', { runtimeId: 'rt-test' }, uncertainErr)).toMatchObject({
      ok: false,
      error: { code: 'checkout_identity_changed' }
    })
    expect(uncertainErr).not.toMatchObject({ data: { effectsApplied: false } })
    // Re-running on original checkout with the held uncertain mutationId succeeds once.
    showWorkspace
      .mockResolvedValueOnce(ws('inst-original'))
      .mockResolvedValueOnce(ws('inst-original'))
      .mockResolvedValueOnce(ws('inst-original'))
    resumeSpy.mockResolvedValueOnce({
      ok: true,
      handle: 'term-po-reopened',
      paneKey: 'pane-po-reopened',
      ptyId: 'pty-po-reopened'
    })
    await expect(partyOpen!.handler(params, ctx)).resolves.toEqual({
      location: { kind: 'terminal', handle: 'term-po-reopened' }
    })
    expect(resumeSpy).toHaveBeenCalledTimes(2)
  })
})
