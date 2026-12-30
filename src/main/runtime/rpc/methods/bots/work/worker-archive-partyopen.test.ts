import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { CheckoutIdentityChangedError } from '../../../../orchestration/workers/checkout-identity'
import { AgentSessionResumeClaims } from '../../../../session-lifecycle/projection/agent-session-resume-claims'
import { WorkspaceAgentSessionResume } from '../../../../session-lifecycle/projection/resume-agent-session-in-workspace'
import { mapRuntimeError } from '../../../responses/rpc-response'
import { ORCHESTRATION_CALLER_METHODS } from '../../orchestration/caller-show'
import { createWorkerReleaseFixture } from '../../orchestration/worker/release/worker-release.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_REVEAL_METHODS } from '../../structured-sessions/conversation/structured-agent-session-reveal'
import { RuntimeWorkspaceSelection } from '../../../../workspaces/runtime-workspace-selection'
import { TerminalWorkspaceTargets } from '../../../../terminal/launch/terminal-workspace-targets'
import { ProjectTerminalSpawnAdmission } from '../../../../terminal/stop/project-terminal-spawn-admission'
import { WorktreeTerminalLeases } from '../../../../terminal/stop/worktree-terminal-leases'
import { dispatchPtySpawn } from '../../../../../ipc/pty/spawn/spawn-dispatch'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { spawnWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { verifyCheckoutIdentity } from '../../../../orchestration/workers/checkout-identity'
import * as ptyRegistry from '../../../../../providers/pty/registry'

const tempDirs: string[] = []
const dbs: OrchestrationDb[] = []

function openFileDb(): OrchestrationDb {
  const dir = mkdtempSync(join(tmpdir(), 'orca-archive-partyopen-'))
  tempDirs.push(dir)
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  dbs.push(db)
  return db
}

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function seedClosedWorkerPartyOpen(suffix: string) {
  const partyOpen = ORCHESTRATION_CALLER_METHODS.find(
    (method) => method.name === 'orchestration.partyOpen'
  )!
  const partyLocation = ORCHESTRATION_CALLER_METHODS.find(
    (method) => method.name === 'orchestration.partyLocation'
  )!
  const f = createWorkerReleaseFixture()
  const db = openFileDb()
  f.db.close()
  f.db = db
  const worktreeId = `repo::/wt/${suffix}`
  const dispatchId = `disp-${suffix}`
  const sessionId = `sess-${suffix}-1`
  const resourceId = `res-${suffix}`
  db.db.prepare(`INSERT INTO runs (id, objective) VALUES (?, ?)`).run(`run-${suffix}`, suffix)
  db.db
    .prepare(
      `INSERT INTO tasks (id, run_id, task_title, display_name, spec, status)
       VALUES (?, ?, ?, ?, 'spec', 'completed')`
    )
    .run(`task-${suffix}`, `run-${suffix}`, suffix, suffix)
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (id, run_id, task_id, creator_orca_session_id, assignee_handle, status)
       VALUES (?, ?, ?, 'sess-home', ?, 'completed')`
    )
    .run(dispatchId, `run-${suffix}`, `task-${suffix}`, `term-${suffix}`)
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, agent_terminal_handle, setup_state, effects, residual_resources, start_options)
       VALUES (?, 'succeeded', 'settled', ?, ?, 'not_applicable', '[]', '[]', '{}')`
    )
    .run(dispatchId, worktreeId, `term-${suffix}`)
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources (
        id, origin_dispatch_id, owner_dispatch_id, worktree_id, worktree_instance_id,
        terminal_handle, pane_key, process_incarnation, host_scope, ownership_state, release_state,
        created_at, resume_session
      ) VALUES (
        ?, ?, ?, ?, 'inst-original',
        ?, ?, ?, '{"kind":"local","hostId":"local"}', 'released', 'released',
        '2026-12-28 12:00:00', ?
      )`
    )
    .run(
      resourceId,
      dispatchId,
      dispatchId,
      worktreeId,
      `term-${suffix}`,
      `pane-${suffix}`,
      `pty-${suffix}:1`,
      JSON.stringify({
        agent: 'claude',
        providerSession: { key: 'session_id', id: sessionId },
        connectionId: null
      })
    )
  vi.spyOn(f.runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue(db)
  vi.spyOn(f.runtime.parts.records, 'getLiveTerminalPaneKey').mockReturnValue(null)
  vi.spyOn(f.runtime.parts.records, 'getTerminalPaneKey').mockReturnValue(null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal local RpcContext for partyOpen/partyLocation.
  const ctx = { runtime: f.runtime, caller: { kind: 'local' } } as never
  const params = { address: `dispatch:${dispatchId}`, messageIds: [] }
  const ws = (instanceId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checkout guard reads id, instanceId, and createdAt.
    ({
      id: worktreeId,
      instanceId,
      createdAt: Date.parse('2026-12-28T12:00:00.250Z')
    }) as never
  const attachResumer = (
    createTerminal: ConstructorParameters<typeof WorkspaceAgentSessionResume>[0]['createTerminal']
  ) => {
    const resume = new WorkspaceAgentSessionResume({
      claims: new AgentSessionResumeClaims({ reported: () => false, watchExit: () => () => {} }),
      resolveLaunchScope: async () => ({
        id: worktreeId,
        path: `/wt/${suffix}`,
        connectionId: null,
        repo: null,
        folderWorkspace: null,
        instanceId: 'inst-original',
        createdAt: Date.parse('2026-12-28T12:00:00.250Z')
      }),
      isLiveInAnotherPane: async () => false,
      getSession: () => null,
      isPaneOwnedRecord: () => true,
      resolveResumeCommand: () => ({
        command: `claude --resume ${sessionId}`,
        env: {},
        startupCommandDelivery: undefined,
        launchConfig: undefined,
        launchAgent: 'claude',
        launchRuntime: undefined,
        resumeProviderSession: { key: 'session_id', id: sessionId }
      }),
      claimSleepRecord: async () => true,
      createTerminal
    })
    vi.spyOn(f.runtime.parts.mobileTerminals, 'resumeAgentSessionInWorkspace').mockImplementation(
      (id, request) => resume.resume(id, request)
    )
  }
  return { partyOpen, partyLocation, f, db, ctx, params, ws, worktreeId, resourceId, attachResumer }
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

describe('checkout identity & partyOpen concurrency (#88729)', () => {
  it('reuses a live user tab even when the original checkout is gone', async () => {
    const { partyOpen, f, ctx, params, attachResumer } = seedClosedWorkerPartyOpen('live-tab')
    const show = vi.spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace')
    const createTerminal = vi.fn()
    attachResumer(createTerminal)
    vi.spyOn(f.runtime.parts.agents, 'getAgentRowsForProviderSession').mockReturnValue([
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: userTabHoldingSession reads agentType, structuredHost, providerSession, paneKey.
      {
        agentType: 'claude',
        structuredHost: undefined,
        providerSession: { key: 'session_id', id: 'sess-live-tab-1' },
        paneKey: 'pane-user-live'
      } as never
    ])
    vi.spyOn(f.runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue('term-user')
    vi.spyOn(f.runtime.parts.agents, 'isTerminalRunningAgent').mockResolvedValue(true)
    show.mockRejectedValue(new Error('workspace_removed'))

    await expect(partyOpen.handler(params, ctx)).resolves.toEqual({
      location: { kind: 'terminal', handle: 'term-user' }
    })
    expect(createTerminal).not.toHaveBeenCalled()
    expect(show).toHaveBeenCalledTimes(1)
    expect(show).toHaveBeenCalledWith(expect.any(String), undefined, undefined, true)
  })

  it('uses read-only workspace lookup and reports effectsApplied=false on first mismatch', async () => {
    const { partyOpen, partyLocation, f, ctx, params, ws } = seedClosedWorkerPartyOpen('first-miss')
    const show = vi
      .spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace')
      .mockResolvedValue(ws('inst-replaced'))

    const located = await partyLocation.handler(params, ctx)
    expect(located.checkoutIdentity).toBe('replaced')
    expect(show).toHaveBeenCalledWith(expect.any(String), undefined, undefined, true)

    const err = await partyOpen.handler(params, ctx).catch((caught: unknown) => caught)
    expect(err).toMatchObject({
      code: 'checkout_identity_changed',
      data: { effectsApplied: false }
    })
    expect(mapRuntimeError('req-1', { runtimeId: 'rt-test' }, err)).toMatchObject({
      error: { code: 'checkout_identity_changed', data: { effectsApplied: false } }
    })
  })

  it('keeps mutationId and omits effectsApplied=false across lost replies and overlapping opens', async () => {
    const { partyOpen, f, ctx, params, ws, attachResumer } = seedClosedWorkerPartyOpen('overlap')
    let currentInstance = 'inst-original'
    vi.spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace').mockImplementation(async () =>
      ws(currentInstance)
    )
    const mutationIds: string[] = []
    const enterProvider = deferred()
    const releaseLostReply = deferred()
    let calls = 0
    attachResumer(async (_scope, opts) => {
      calls += 1
      mutationIds.push(opts?.createMutation?.id ?? '')
      if (calls === 1) {
        enterProvider.resolve()
        await releaseLostReply.promise
        throw new Error('transport_reply_lost')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resumeAgentSessionInWorkspace reads only tab.status/ptyId/terminal/parentTabId/leafId.
      return {
        tab: {
          status: 'ready',
          ptyId: 'pty-reconciled',
          terminal: 'term-reconciled',
          parentTabId: 'tab-ov',
          leafId: '00000000-0000-4000-8000-000000000001'
        }
      } as never
    })

    const attemptA = partyOpen.handler(params, ctx).catch((caught: unknown) => caught)
    await enterProvider.promise
    // Overlapping B hits replaced checkout while A is inside provider: must not report effectsApplied=false.
    currentInstance = 'inst-replaced'
    const errB = await partyOpen.handler(params, ctx).catch((caught: unknown) => caught)
    expect(errB).toMatchObject({ code: 'checkout_identity_changed' })
    expect(mapRuntimeError('req-b', { runtimeId: 'rt-test' }, errB)).not.toMatchObject({
      error: { data: { effectsApplied: false } }
    })

    releaseLostReply.resolve()
    await attemptA
    // Retry while checkout is still replaced keeps uncertain state and omits effectsApplied=false.
    const errC = await partyOpen.handler(params, ctx).catch((caught: unknown) => caught)
    expect(errC).toMatchObject({ code: 'checkout_identity_changed' })
    expect(mapRuntimeError('req-c', { runtimeId: 'rt-test' }, errC)).not.toMatchObject({
      error: { data: { effectsApplied: false } }
    })

    // Restoring the original checkout reconciles using the original mutationId.
    currentInstance = 'inst-original'
    await expect(partyOpen.handler(params, ctx)).resolves.toEqual({
      location: { kind: 'terminal', handle: 'term-reconciled' }
    })
    expect(mutationIds).toHaveLength(2)
    expect(mutationIds[0]).toBeTruthy()
    expect(mutationIds[1]).toBe(mutationIds[0])
  })

  it('preserves pending entry on no_resume_command and records success even while another reopen is in flight', async () => {
    const { partyOpen, f, ctx, params, ws, attachResumer } = seedClosedWorkerPartyOpen('opened')
    let currentInstance = 'inst-original'
    vi.spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace').mockImplementation(async () =>
      ws(currentInstance)
    )
    const releaseA = deferred()
    const releaseB = deferred()
    const mutationIds: string[] = []
    let attempt = 0
    attachResumer(async (_scope, opts) => {
      attempt += 1
      mutationIds.push(opts?.createMutation?.id ?? '')
      if (attempt === 1) {
        await releaseA.promise
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resumeAgentSessionInWorkspace reads only tab.status/ptyId/terminal/parentTabId/leafId.
        return {
          tab: {
            status: 'ready',
            ptyId: 'pty-a',
            terminal: 'term-a',
            parentTabId: 'tab-a',
            leafId: '00000000-0000-4000-8000-000000000002'
          }
        } as never
      }
      await releaseB.promise
      throw new CheckoutIdentityChangedError()
    })

    const promiseA = partyOpen.handler(params, ctx)
    const promiseB = partyOpen.handler(params, ctx).catch((caught: unknown) => caught)
    await vi.waitFor(() => expect(attempt).toBe(2))
    // A confirms open while B is still inside reopen; B then throws pre-spawn checkout mismatch.
    releaseA.resolve()
    await expect(promiseA).resolves.toEqual({ location: { kind: 'terminal', handle: 'term-a' } })
    releaseB.resolve()
    const errB = await promiseB
    expect(errB).toMatchObject({ code: 'checkout_identity_changed' })
    expect(mapRuntimeError('req-b2', { runtimeId: 'rt-test' }, errB)).not.toMatchObject({
      error: { data: { effectsApplied: false } }
    })
    expect(mutationIds[1]).toBe(mutationIds[0])

    vi.spyOn(f.runtime.parts.agents, 'getAgentRowsForProviderSession').mockReturnValue([
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal row for userTabHoldingSession.
      {
        agentType: 'claude',
        structuredHost: undefined,
        providerSession: { key: 'session_id', id: 'sess-opened-1' },
        paneKey: 'tab-a:00000000-0000-4000-8000-000000000002'
      } as never
    ])
    vi.spyOn(f.runtime.parts.agents, 'isTerminalRunningAgent').mockResolvedValue(true)
    vi.spyOn(f.runtime.parts.records, 'getTerminalHandleForPaneKey').mockImplementation((paneKey) =>
      paneKey === 'tab-a:00000000-0000-4000-8000-000000000002' ? 'term-a' : null
    )
    currentInstance = 'inst-original'
    expect(await partyOpen.handler(params, ctx)).toEqual({
      location: { kind: 'terminal', handle: 'term-a' }
    })
    expect(attempt).toBe(2)
  })

  it('updates worktree_instance_id on workspace move and preserves it on pane-only rekey', () => {
    const { db, worktreeId, resourceId } = seedClosedWorkerPartyOpen('refile')
    db.db
      .prepare(`UPDATE worker_terminal_resources SET release_state = 'not_requested' WHERE id = ?`)
      .run(resourceId)

    db.workerTerminals.rekeyWorkerTerminalResourcePaneKey({
      fromPaneKey: 'pane-refile',
      toPaneKey: 'pane-refile-rekeyed'
    })
    expect(db.workerTerminals.getWorkerTerminalResource(resourceId)).toMatchObject({
      pane_key: 'pane-refile-rekeyed',
      worktree_id: worktreeId,
      worktree_instance_id: 'inst-original'
    })

    db.workerTerminals.refileWorkerTerminalResources({
      paneKey: 'pane-refile-rekeyed',
      worktreeId: 'repo::/wt/dest',
      worktreeInstanceId: 'inst-dest'
    })
    expect(db.workerTerminals.getWorkerTerminalResource(resourceId)).toMatchObject({
      worktree_id: 'repo::/wt/dest',
      worktree_instance_id: 'inst-dest'
    })
  })

  it('refuses agentSession.reveal before tab publication with checkout_identity_changed on instance mismatch', async () => {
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
    const show = vi
      .spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace')
      .mockResolvedValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reveal guard reads only instanceId.
        { id: 'repo::/wt/reused', instanceId: 'inst-replacement' } as never
      )

    const reply = await STRUCTURED_AGENT_SESSION_REVEAL_METHODS[0]!.handler(
      { sessionId: 'sess-reveal-1', expectedWorktreeInstanceId: 'inst-original' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal local owner context for reveal handler.
      {
        runtime: f.runtime,
        caller: { kind: 'local' },
        callerScope: { kind: 'owner' },
        capabilities: new Set(['structured-agent-session.v1'])
      } as never
    )

    expect(reply).toMatchObject({
      ok: false,
      refusal: { code: 'checkout_identity_changed', details: { effectsApplied: false } }
    })
    expect(show).toHaveBeenCalledWith('id:repo::/wt/reused', 'local', undefined, true)
    expect(publishTab).not.toHaveBeenCalled()
  })

  it('keeps pre-effect reopen refusals (worker_asleep) non-uncertain so later mismatch still reports effectsApplied=false', async () => {
    const { partyOpen, f, ctx, params, ws } = seedClosedWorkerPartyOpen('pre-effect')
    let currentInstance = 'inst-original'
    vi.spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace').mockImplementation(async () =>
      ws(currentInstance)
    )
    vi.spyOn(f.runtime.parts.mobileTerminals, 'resumeAgentSessionInWorkspace').mockResolvedValue({
      ok: false,
      reason: 'window_owns_wake'
    })
    await expect(partyOpen.handler(params, ctx)).rejects.toMatchObject({ code: 'worker_asleep' })
    currentInstance = 'inst-replaced'
    await expect(partyOpen.handler(params, ctx)).rejects.toMatchObject({
      code: 'checkout_identity_changed',
      data: { effectsApplied: false }
    })
  })

  it('resumes an unchanged folder worker with no live tab and refuses replaced, removed, or wrong-host folders', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-folder-worker-'))
    tempDirs.push(dir)
    const expectedCheckout = {
      recordedInstanceId: null,
      recordedCreatedAt: '2026-12-28 12:00:00'
    }
    const runFolderCheck = async (cfg: {
      createdAt: number
      deleted?: boolean
      spawnConnectionId?: string | null
    }) => {
      const folder = {
        id: 'fld-worker-1',
        projectGroupId: 'grp-1',
        name: 'Synthetic Folder',
        folderPath: dir,
        connectionId: null,
        executionHostId: 'local' as const,
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: cfg.createdAt,
        createdAt: cfg.createdAt,
        updatedAt: cfg.createdAt
      }
      const store = {
        getSettings: () => ({}),
        getRepos: () => [],
        getRepo: () => undefined,
        getProjectGroups: () => [{ id: 'grp-1', name: 'Group 1', connectionId: null }],
        getFolderWorkspaces: () => (cfg.deleted ? [] : [folder]),
        getFolderWorkspace: (id: string) => (!cfg.deleted && id === folder.id ? folder : undefined),
        peekWorktreeMetaForHost: () => undefined
      }
      const selection = new RuntimeWorkspaceSelection({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store covers folder scope.
        getStore: () => store as never,
        resolveCandidate: async () => ({ kind: 'folder', folder, hostId: 'local' }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: folder row conversion.
        folderToWorktree: (f) => folderWorkspaceToWorktree(f) as never,
        floatingToWorktree: () => {
          throw new Error('unexpected floating')
        }
      })
      const targets = new TerminalWorkspaceTargets({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store covers launch target.
        getStore: () => store as never,
        selection,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: folder row conversion.
        folderToWorktree: (f) => folderWorkspaceToWorktree(f) as never,
        resolveGitWorktree: async () => {
          throw new Error('unexpected git worktree')
        },
        savedLocalWorktree: () => null,
        showWorktree: async () => {
          throw new Error('unexpected showWorktree')
        }
      })
      const scope = await targets.scopeOf('id:folder:fld-worker-1', undefined, { wslUserAct: true })
      const scopeVerdict = verifyCheckoutIdentity({
        recordedInstanceId: expectedCheckout.recordedInstanceId,
        recordedCreatedAt: expectedCheckout.recordedCreatedAt,
        workspace: scope
      })
      const admission = new ProjectTerminalSpawnAdmission(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store covers folder lookup.
        () => store as never,
        new WorktreeTerminalLeases(() => {})
      )
      const providerSpawn = vi.fn(async () => ({ id: 'pty-fld-1', incarnationId: 'inc-fld-1' }))
      const provider = { spawn: providerSpawn }
      if (!cfg.spawnConnectionId) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal provider covers spawn preflight.
        vi.spyOn(ptyRegistry, 'getLocalPtyProvider').mockReturnValue(provider as never)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal adapter exercises real lease + spawn guard.
      const adapter = {
        state: {
          spawnOptions: { cwd: dir },
          cwd: dir,
          provider,
          result: { id: '' },
          releaseWorktreeSpawn: undefined,
          preAdoptedStablePane: null,
          stablePaneOwner: null,
          stablePaneBindingPersisted: false,
          pendingRegistrationPtyId: null,
          pendingRegistrationClaim: undefined,
          rejectedRegistrationCandidate: null,
          provedSnapshotSeq: undefined,
          preparedProvisionalExecutionContext: false,
          paneSpawnReservationKey: null,
          paneSpawnReservation: null,
          finishTerminalInstall: () => {},
          deps: {
            store,
            trustedTerminalHandleEnv: new Set<string>(),
            runtime: {
              parts: {
                ptyHost: {
                  acquireWorktreeTerminalSpawn: (
                    target: Parameters<ProjectTerminalSpawnAdmission['acquire']>[0],
                    opts: Parameters<ProjectTerminalSpawnAdmission['acquire']>[1]
                  ) => admission.acquire(target, opts),
                  ptyExecutionContexts: { prepare: () => false },
                  ptyRegistrationClaims: { narrow: () => true }
                },
                // Mirrors real spawn-dispatch: showManagedTerminalWorkspace returns folderWorkspaceToWorktree (no instanceId).
                catalog: {
                  showManagedTerminalWorkspace: async () => folderWorkspaceToWorktree(folder)
                },
                window: { windowOwnership: undefined },
                registry: {
                  beginPtyRegistration: () => undefined,
                  cancelPendingPtyRegistration: () => {},
                  assertPtyRegistrationAllowed: () => {}
                },
                output: { getPtyOutputSequence: () => 0 },
                screens: {
                  resolveProviderSnapshotSequence: () => undefined,
                  synchronizePtyOutputSequenceFromProvider: () => null
                },
                launches: { getTerminalLaunchResult: () => ({}) },
                resume: { agentSessionResumeClaims: undefined }
              }
            }
          },
          args: {
            worktreeId: 'folder:fld-worker-1',
            connectionId: cfg.spawnConnectionId ?? null,
            expectedCheckout
          }
        },
        prepare: async () => {},
        commit: async () => ({ kind: 'fresh' }),
        facts: () => ({ sessionId: undefined, paneKey: null })
      } as never
      return { scope, scopeVerdict, admission, providerSpawn, adapter }
    }

    const original = await runFolderCheck({ createdAt: Date.parse('2026-12-28T11:59:00.000Z') })
    expect(original.scopeVerdict).toBe('exact')
    await dispatchPtySpawn(original.adapter)
    expect(original.providerSpawn).toHaveBeenCalledTimes(1)

    const replaced = await runFolderCheck({ createdAt: Date.parse('2026-12-28T12:05:00.000Z') })
    expect(replaced.scopeVerdict).toBe('replaced')
    await expect(dispatchPtySpawn(replaced.adapter)).rejects.toThrow('checkout_identity_changed')
    expect(replaced.providerSpawn).not.toHaveBeenCalled()

    const wrongHost = await runFolderCheck({
      createdAt: Date.parse('2026-12-28T11:59:00.000Z'),
      spawnConnectionId: 'ssh-other-host'
    })
    await expect(dispatchPtySpawn(wrongHost.adapter)).rejects.toThrow('checkout_identity_changed')
    expect(wrongHost.providerSpawn).not.toHaveBeenCalled()

    const deletedStore = {
      getSettings: () => ({}),
      getRepos: () => [],
      getRepo: () => undefined,
      getProjectGroups: () => [{ id: 'grp-1', name: 'Group 1', connectionId: null }],
      getFolderWorkspaces: () => [],
      getFolderWorkspace: () => undefined,
      peekWorktreeMetaForHost: () => undefined
    }
    const deletedAdmission = new ProjectTerminalSpawnAdmission(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store covers deleted folder.
      () => deletedStore as never,
      new WorktreeTerminalLeases(() => {})
    )
    await expect(
      runFolderCheck({ createdAt: Date.parse('2026-12-28T11:59:00.000Z'), deleted: true })
    ).rejects.toThrow('selector_not_found')
    await expect(
      deletedAdmission.acquire(spawnWorktreeTarget('folder:fld-worker-1', null), {
        expectedCheckout,
        resolveExpectedCheckoutWorkspace: async () => original.scope
      })
    ).rejects.toThrow('checkout_identity_changed')

    const makeInheritedStore = (groups: unknown[], folders: unknown[]) => ({
      getSettings: () => ({}),
      getRepos: () => [],
      getRepo: () => undefined,
      getProjectGroups: () => groups,
      getFolderWorkspaces: () => folders,
      peekWorktreeMetaForHost: () => undefined
    })
    const inheritedFolder = {
      id: 'fld-ssh-1',
      projectGroupId: 'grp-ssh',
      name: 'Inherited SSH Folder',
      folderPath: '/remote/synthetic-folder',
      connectionId: null,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: Date.parse('2026-12-28T11:59:00.000Z'),
      createdAt: Date.parse('2026-12-28T11:59:00.000Z'),
      updatedAt: Date.parse('2026-12-28T11:59:00.000Z')
    }
    const sshStore = makeInheritedStore(
      [{ id: 'grp-ssh', name: 'SSH Group', connectionId: 'ssh-group-1' }],
      [inheritedFolder]
    )
    const sshAdmission = new ProjectTerminalSpawnAdmission(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store covers inherited SSH group lookup.
      () => sshStore as never,
      new WorktreeTerminalLeases(() => {})
    )
    const releaseSsh = await sshAdmission.acquire(
      spawnWorktreeTarget('folder:fld-ssh-1', 'ssh-group-1'),
      { expectedCheckout }
    )
    releaseSsh()
    await expect(
      sshAdmission.acquire(spawnWorktreeTarget('folder:fld-ssh-1', null), { expectedCheckout })
    ).rejects.toThrow('checkout_identity_changed')

    const ambiguousStore = makeInheritedStore(
      [{ id: 'grp-ssh', name: 'SSH Group', connectionId: 'ssh-group-1' }],
      [inheritedFolder, { ...inheritedFolder, name: 'Duplicate SSH Folder' }]
    )
    const ambiguousAdmission = new ProjectTerminalSpawnAdmission(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store covers duplicate folder ambiguity.
      () => ambiguousStore as never,
      new WorktreeTerminalLeases(() => {})
    )
    await expect(
      ambiguousAdmission.acquire(spawnWorktreeTarget('folder:fld-ssh-1', 'ssh-group-1'), {
        expectedCheckout
      })
    ).rejects.toThrow('checkout_identity_changed')
  })
})
