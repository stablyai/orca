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

const tempDirs: string[] = []
const dbs: OrchestrationDb[] = []

function openFileDb(): OrchestrationDb {
  const dir = mkdtempSync(join(tmpdir(), 'orca-archive-partyopen-'))
  tempDirs.push(dir)
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  dbs.push(db)
  return db
}

function seedClosedWorkerPartyOpen(suffix: string) {
  const partyOpen = ORCHESTRATION_CALLER_METHODS.find(
    (method) => method.name === 'orchestration.partyOpen'
  )
  expect(partyOpen).toBeDefined()
  const f = createWorkerReleaseFixture()
  const db = openFileDb()
  f.db.close()
  f.db = db
  const worktreeId = `repo::/wt/${suffix}`
  const dispatchId = `disp-${suffix}`
  const sessionId = `sess-${suffix}-1`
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
      `res-${suffix}`,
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes minimal local RpcContext consumed by partyOpen handler.
  const ctx = { runtime: f.runtime, caller: { kind: 'local' } } as never
  const params = { address: `dispatch:${dispatchId}`, messageIds: [] }
  const ws = (instanceId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checkout guard reads only id, instanceId, and createdAt.
    ({
      id: worktreeId,
      instanceId,
      createdAt: Date.parse('2026-12-28T12:00:00.250Z')
    }) as never
  const attachResumer = (
    createTerminal: ConstructorParameters<typeof WorkspaceAgentSessionResume>[0]['createTerminal']
  ) => {
    const resume = new WorkspaceAgentSessionResume({
      claims: new AgentSessionResumeClaims({
        reported: () => false,
        watchExit: () => () => {}
      }),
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
  return { partyOpen: partyOpen!, f, ctx, params, ws, sessionId, attachResumer }
}

afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('worker archive partyOpen pending state (#88729)', () => {
  it('preserves mutationId and omits effectsApplied=false when retry hits checkout_identity_changed after a lost reply', async () => {
    const { partyOpen, f, ctx, params, ws, attachResumer } = seedClosedWorkerPartyOpen('lost')
    vi.spyOn(f.runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    vi.spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue(
      ws('inst-original')
    )
    const mutationIds: string[] = []
    let providerSpawnCount = 0
    let attempt = 0
    attachResumer(async (_worktreeId, launch) => {
      if (!launch) {
        throw new Error('expected launch options')
      }
      mutationIds.push(launch.createMutation!.id)
      attempt += 1
      if (attempt === 1) {
        providerSpawnCount += 1
        launch.onPtySpawnDispatched?.()
        throw new Error('lost reply')
      }
      if (attempt === 2) {
        throw new CheckoutIdentityChangedError()
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume claim bind ignores the second arg.
      launch.onPtyCreated?.('pty-lost-reconciled', {} as never)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume reads only tab fields.
      return {
        tab: {
          status: 'ready',
          ptyId: 'pty-lost-reconciled',
          terminal: 'term-lost-reconciled',
          parentTabId: 'tab-lost',
          leafId: '00000000-0000-4000-8000-000000000002'
        }
      } as never
    })

    await expect(partyOpen.handler(params, ctx)).rejects.toMatchObject({
      code: 'worker_reopen_failed'
    })
    expect(providerSpawnCount).toBe(1)

    let mismatchErr: unknown
    try {
      await partyOpen.handler(params, ctx)
    } catch (error) {
      mismatchErr = error
    }
    expect(mismatchErr).toMatchObject({ code: 'checkout_identity_changed' })
    expect(mismatchErr).not.toMatchObject({ data: { effectsApplied: false } })
    expect(mapRuntimeError('req-lost-2', { runtimeId: 'rt-test' }, mismatchErr)).not.toMatchObject({
      error: { data: { effectsApplied: false } }
    })
    expect(providerSpawnCount).toBe(1)

    await expect(partyOpen.handler(params, ctx)).resolves.toEqual({
      location: { kind: 'terminal', handle: 'term-lost-reconciled' }
    })
    expect(providerSpawnCount).toBe(1)
    expect(mutationIds).toHaveLength(3)
    expect(mutationIds[1]).toBe(mutationIds[0])
    expect(mutationIds[2]).toBe(mutationIds[0])
  })

  it('uses live pending state across awaits so overlapping opens never report effectsApplied=false or wipe mutationId', async () => {
    const { partyOpen, f, ctx, params, ws, sessionId, attachResumer } =
      seedClosedWorkerPartyOpen('ov')
    const mutationIds: string[] = []
    let providerEnteredResolve!: () => void
    const providerEntered = new Promise<void>((resolve) => {
      providerEnteredResolve = resolve
    })
    let releaseProvider!: (rejectWith?: Error) => void
    attachResumer(async (_worktreeId, launch) => {
      if (!launch) {
        throw new Error('expected launch options')
      }
      mutationIds.push(launch.createMutation!.id)
      if (mutationIds.length === 1) {
        launch.onPtySpawnDispatched?.()
        providerEnteredResolve()
        await new Promise<void>((resolve, reject) => {
          releaseProvider = (err) => (err ? reject(err) : resolve())
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume claim bind ignores the second arg.
      launch.onPtyCreated?.('pty-ov-reconciled', {} as never)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume reads only tab fields.
      return {
        tab: {
          status: 'ready',
          ptyId: 'pty-ov-reconciled',
          terminal: 'term-ov-reconciled',
          parentTabId: 'tab-ov',
          leafId: '00000000-0000-4000-8000-000000000003'
        }
      } as never
    })
    vi.spyOn(f.runtime.parts.records, 'getTerminalHandleForPaneKey').mockImplementation((paneKey) =>
      paneKey === 'pane-ov-live' ? 'term-ov-live' : null
    )
    vi.spyOn(f.runtime.parts.agents, 'getAgentRowsForProviderSession').mockReturnValue([
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: userTabHoldingSession reads only these fields.
      {
        agentType: 'claude',
        structuredHost: undefined,
        providerSession: { key: 'session_id', id: sessionId },
        paneKey: 'pane-ov-live'
      } as never
    ])
    let callAResolveTabCheck!: () => void
    let tabCheckCount = 0
    vi.spyOn(f.runtime.parts.agents, 'isTerminalRunningAgent').mockImplementation(async () => {
      tabCheckCount += 1
      if (tabCheckCount === 1) {
        await new Promise<void>((resolve) => {
          callAResolveTabCheck = resolve
        })
      }
      return false
    })
    let swapCallASecondCheck = false
    let showCount = 0
    const showSpy = vi
      .spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace')
      .mockImplementation(async () => {
        showCount += 1
        return swapCallASecondCheck && showCount >= 6 ? ws('inst-swap-ov') : ws('inst-original')
      })

    const callA = partyOpen.handler(params, ctx).then(
      () => undefined,
      (error: unknown) => error
    )
    await vi.waitFor(() => expect(tabCheckCount).toBe(1))
    const callB = partyOpen.handler(params, ctx).then(
      () => undefined,
      (error: unknown) => error
    )
    await providerEntered

    swapCallASecondCheck = true
    callAResolveTabCheck()
    const errA = await callA
    expect(errA).toMatchObject({ code: 'checkout_identity_changed' })
    expect(errA).not.toMatchObject({ data: { effectsApplied: false } })

    let callDResolveFirstCheck!: () => void
    let callDShowCalls = 0
    showSpy.mockImplementation(async () => {
      callDShowCalls += 1
      if (callDShowCalls === 2) {
        await new Promise<void>((resolve) => {
          callDResolveFirstCheck = resolve
        })
        return ws('inst-swap-first')
      }
      return ws('inst-original')
    })
    const callD = partyOpen.handler(params, ctx).then(
      () => undefined,
      (error: unknown) => error
    )
    await vi.waitFor(() => expect(callDShowCalls).toBe(2))
    callDResolveFirstCheck()
    const errD = await callD
    expect(errD).toMatchObject({ code: 'checkout_identity_changed' })
    expect(errD).not.toMatchObject({ data: { effectsApplied: false } })

    releaseProvider(new Error('lost reply during overlap'))
    await expect(callB).resolves.toMatchObject({ code: 'worker_reopen_failed' })

    showSpy.mockResolvedValue(ws('inst-original'))
    await expect(partyOpen.handler(params, ctx)).resolves.toEqual({
      location: { kind: 'terminal', handle: 'term-ov-reconciled' }
    })
    expect(mutationIds).toHaveLength(2)
    expect(mutationIds[1]).toBe(mutationIds[0])
  })

  it('keeps pending entry when A returns no_resume_command while B still holds it across second check', async () => {
    const { partyOpen, f, ctx, params, ws } = seedClosedWorkerPartyOpen('nr')
    vi.spyOn(f.runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    const resumeMutationIds: string[] = []
    let providerSpawnCount = 0
    let resolveLaunchCount = 0
    let bProviderEnteredResolve!: () => void
    const bProviderEntered = new Promise<void>((resolve) => {
      bProviderEnteredResolve = resolve
    })
    let releaseBProvider!: (err?: Error) => void
    const resume = new WorkspaceAgentSessionResume({
      claims: new AgentSessionResumeClaims({
        reported: () => false,
        watchExit: () => () => {}
      }),
      resolveLaunchScope: async () => {
        resolveLaunchCount += 1
        // A's transient lookup failure produces no_resume_command while B still holds the entry.
        if (resolveLaunchCount === 1) {
          throw new Error('transient catalog failure')
        }
        return {
          id: 'repo::/wt/nr',
          path: '/wt/nr',
          connectionId: null,
          repo: null,
          folderWorkspace: null,
          instanceId: 'inst-original',
          createdAt: Date.parse('2026-12-28T12:00:00.250Z')
        }
      },
      isLiveInAnotherPane: async () => false,
      getSession: () => null,
      isPaneOwnedRecord: () => true,
      resolveResumeCommand: () => ({
        command: 'claude --resume sess-nr-1',
        env: {},
        startupCommandDelivery: undefined,
        launchConfig: undefined,
        launchAgent: 'claude',
        launchRuntime: undefined,
        resumeProviderSession: { key: 'session_id', id: 'sess-nr-1' }
      }),
      claimSleepRecord: async () => true,
      createTerminal: async (_worktreeId, launch) => {
        if (!launch) {
          throw new Error('expected launch options')
        }
        if (providerSpawnCount === 0) {
          providerSpawnCount += 1
          launch.onPtySpawnDispatched?.()
          bProviderEnteredResolve()
          await new Promise<void>((resolve, reject) => {
            releaseBProvider = (err) => (err ? reject(err) : resolve())
          })
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume claim bind ignores the second arg.
        launch.onPtyCreated?.('pty-nr-reconciled', {} as never)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume reads only tab fields.
        return {
          tab: {
            status: 'ready',
            ptyId: 'pty-nr-reconciled',
            terminal: 'term-nr-reconciled',
            parentTabId: 'tab-nr',
            leafId: '00000000-0000-4000-8000-000000000004'
          }
        } as never
      }
    })
    vi.spyOn(f.runtime.parts.mobileTerminals, 'resumeAgentSessionInWorkspace').mockImplementation(
      (id, request) => {
        resumeMutationIds.push(request.mutationId)
        return resume.resume(id, request)
      }
    )

    let bSecondCheckEnteredResolve!: () => void
    const bSecondCheckEntered = new Promise<void>((resolve) => {
      bSecondCheckEnteredResolve = resolve
    })
    let releaseBSecondCheck!: () => void
    let showCount = 0
    const showSpy = vi
      .spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace')
      .mockImplementation(async () => {
        showCount += 1
        // B: 1=locateParty, 2=first check, 3=second check (pause here).
        if (showCount === 3) {
          bSecondCheckEnteredResolve()
          await new Promise<void>((resolve) => {
            releaseBSecondCheck = resolve
          })
        }
        return ws('inst-original')
      })

    const callB = partyOpen.handler(params, ctx).then(
      () => undefined,
      (error: unknown) => error
    )
    await bSecondCheckEntered

    // A joins B's entry and returns null (no_resume_command) while B is paused at second check.
    const resA = await partyOpen.handler(params, ctx)
    expect(resA).toMatchObject({ location: null, lost: 'terminal' })

    // Release B so it enters provider and holds in-flight.
    releaseBSecondCheck()
    await bProviderEntered

    // C encounters a replaced checkout while B is in provider: must NOT emit effectsApplied=false.
    showSpy.mockImplementation(async () => ws('inst-swap-c'))
    let errC: unknown
    try {
      await partyOpen.handler(params, ctx)
    } catch (error) {
      errC = error
    }
    expect(errC).toMatchObject({ code: 'checkout_identity_changed' })
    expect(errC).not.toMatchObject({ data: { effectsApplied: false } })
    expect(mapRuntimeError('req-nr-c', { runtimeId: 'rt-test' }, errC)).not.toMatchObject({
      error: { data: { effectsApplied: false } }
    })

    // B loses reply; D retries on original checkout and MUST reuse B's mutationId (one spawn, one reconcile).
    releaseBProvider(new Error('lost reply'))
    await expect(callB).resolves.toMatchObject({ code: 'worker_reopen_failed' })
    showSpy.mockResolvedValue(ws('inst-original'))
    await expect(partyOpen.handler(params, ctx)).resolves.toEqual({
      location: { kind: 'terminal', handle: 'term-nr-reconciled' }
    })
    expect(providerSpawnCount).toBe(1)
    expect(resumeMutationIds).toHaveLength(3)
    expect(resumeMutationIds[1]).toBe(resumeMutationIds[0])
    expect(resumeMutationIds[2]).toBe(resumeMutationIds[0])

    // Once safely settled with no holders, a later replacement checkout cleanly reports effectsApplied=false.
    showSpy.mockResolvedValueOnce(ws('inst-original')).mockResolvedValueOnce(ws('inst-swap-after'))
    let errAfter: unknown
    try {
      await partyOpen.handler(params, ctx)
    } catch (error) {
      errAfter = error
    }
    expect(errAfter).toMatchObject({
      code: 'checkout_identity_changed',
      data: { effectsApplied: false }
    })
  })

  it('records hasOpened immediately when A succeeds while B is still in reopen, even if B returns no_resume_command or loses reply', async () => {
    const { partyOpen, f, ctx, params, ws } = seedClosedWorkerPartyOpen('ho')
    vi.spyOn(f.runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    const resumeMutationIds: string[] = []
    let providerSpawnCount = 0
    let resolveCount = 0
    let bScopeEnteredResolve!: () => void
    const bScopeEntered = new Promise<void>((resolve) => {
      bScopeEnteredResolve = resolve
    })
    let releaseBScope!: (mode: 'no_resume' | 'ok') => void
    let aProviderEnteredResolve!: () => void
    const aProviderEntered = new Promise<void>((resolve) => {
      aProviderEnteredResolve = resolve
    })
    let releaseAProvider!: () => void
    let createCallCount = 0

    const resume = new WorkspaceAgentSessionResume({
      claims: new AgentSessionResumeClaims({
        reported: () => false,
        watchExit: () => () => {}
      }),
      resolveLaunchScope: async () => {
        resolveCount += 1
        if (resolveCount === 2) {
          bScopeEnteredResolve()
          const mode = await new Promise<'no_resume' | 'ok'>((resolve) => {
            releaseBScope = resolve
          })
          if (mode === 'no_resume') {
            throw new Error('transient scope failure')
          }
        }
        return {
          id: 'repo::/wt/ho',
          path: '/wt/ho',
          connectionId: null,
          repo: null,
          folderWorkspace: null,
          instanceId: 'inst-original',
          createdAt: Date.parse('2026-12-28T12:00:00.250Z')
        }
      },
      isLiveInAnotherPane: async () => false,
      getSession: () => null,
      isPaneOwnedRecord: () => true,
      resolveResumeCommand: () => ({
        command: 'claude --resume sess-ho-1',
        env: {},
        startupCommandDelivery: undefined,
        launchConfig: undefined,
        launchAgent: 'claude',
        launchRuntime: undefined,
        resumeProviderSession: { key: 'session_id', id: 'sess-ho-1' }
      }),
      claimSleepRecord: async () => true,
      createTerminal: async (_worktreeId, launch) => {
        if (!launch) {
          throw new Error('expected launch options')
        }
        createCallCount += 1
        if (createCallCount === 1) {
          providerSpawnCount += 1
          launch.onPtySpawnDispatched?.()
          aProviderEnteredResolve()
          await new Promise<void>((resolve) => {
            releaseAProvider = resolve
          })
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume claim bind ignores the second arg.
        launch.onPtyCreated?.('pty-ho-ok', {} as never)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume reads only tab fields.
        return {
          tab: {
            status: 'ready',
            ptyId: 'pty-ho-ok',
            terminal: 'term-ho-ok',
            parentTabId: 'tab-ho',
            leafId: '00000000-0000-4000-8000-000000000005'
          }
        } as never
      }
    })
    vi.spyOn(f.runtime.parts.mobileTerminals, 'resumeAgentSessionInWorkspace').mockImplementation(
      (id, request) => {
        resumeMutationIds.push(request.mutationId)
        return resume.resume(id, request)
      }
    )

    let cSecondCheckEnteredResolve!: () => void
    const cSecondCheckEntered = new Promise<void>((resolve) => {
      cSecondCheckEnteredResolve = resolve
    })
    let releaseCSecondCheck!: () => void
    let showCount = 0
    const showSpy = vi
      .spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace')
      .mockImplementation(async () => {
        showCount += 1
        if (showCount === 3) {
          cSecondCheckEnteredResolve()
          await new Promise<void>((resolve) => {
            releaseCSecondCheck = resolve
          })
          return ws('inst-swap-c')
        }
        return ws('inst-original')
      })

    // Sequence 1: C pauses at second check, A enters provider, B pauses in resolveLaunchScope.
    const callC = partyOpen.handler(params, ctx).then(
      () => undefined,
      (error: unknown) => error
    )
    await cSecondCheckEntered
    const callA = partyOpen.handler(params, ctx)
    await aProviderEntered
    const callB = partyOpen.handler(params, ctx)
    await bScopeEntered

    // A succeeds while B is still reopening, then B returns no_resume_command.
    releaseAProvider()
    await expect(callA).resolves.toEqual({ location: { kind: 'terminal', handle: 'term-ho-ok' } })
    releaseBScope('no_resume')
    await expect(callB).resolves.toMatchObject({ location: null, lost: 'terminal' })

    // C wakes up seeing replaced checkout: MUST NOT report effectsApplied=false.
    releaseCSecondCheck()
    const errC = await callC
    expect(errC).toMatchObject({ code: 'checkout_identity_changed' })
    expect(errC).not.toMatchObject({ data: { effectsApplied: false } })
    expect(mapRuntimeError('req-ho-c', { runtimeId: 'rt-test' }, errC)).not.toMatchObject({
      error: { data: { effectsApplied: false } }
    })
    expect(providerSpawnCount).toBe(1)
    expect(resumeMutationIds[1]).toBe(resumeMutationIds[0])

    // Once C exits, entry is released cleanly so a fresh replacement check reports effectsApplied=false.
    showSpy.mockResolvedValueOnce(ws('inst-original')).mockResolvedValueOnce(ws('inst-swap-clean'))
    let errClean: unknown
    try {
      await partyOpen.handler(params, ctx)
    } catch (error) {
      errClean = error
    }
    expect(errClean).toMatchObject({
      code: 'checkout_identity_changed',
      data: { effectsApplied: false }
    })
  })

  it('preserves uncertain and mutationId when A succeeds while B is reopening and B later loses reply', async () => {
    const { partyOpen, f, ctx, params, ws } = seedClosedWorkerPartyOpen('ho2')
    vi.spyOn(f.runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    const resumeMutationIds: string[] = []
    let resolveCount = 0
    let bScopeEnteredResolve!: () => void
    const bScopeEntered = new Promise<void>((resolve) => {
      bScopeEnteredResolve = resolve
    })
    let releaseBScope!: () => void
    let aProviderEnteredResolve!: () => void
    const aProviderEntered = new Promise<void>((resolve) => {
      aProviderEnteredResolve = resolve
    })
    let releaseAProvider!: () => void
    let createCallCount = 0
    const resume = new WorkspaceAgentSessionResume({
      claims: new AgentSessionResumeClaims({
        reported: () => false,
        watchExit: () => () => {}
      }),
      resolveLaunchScope: async () => {
        resolveCount += 1
        if (resolveCount === 2) {
          bScopeEnteredResolve()
          await new Promise<void>((resolve) => {
            releaseBScope = resolve
          })
        }
        return {
          id: 'repo::/wt/ho2',
          path: '/wt/ho2',
          connectionId: null,
          repo: null,
          folderWorkspace: null,
          instanceId: 'inst-original',
          createdAt: Date.parse('2026-12-28T12:00:00.250Z')
        }
      },
      isLiveInAnotherPane: async () => false,
      getSession: () => null,
      isPaneOwnedRecord: () => true,
      resolveResumeCommand: () => ({
        command: 'claude --resume sess-ho2-1',
        env: {},
        startupCommandDelivery: undefined,
        launchConfig: undefined,
        launchAgent: 'claude',
        launchRuntime: undefined,
        resumeProviderSession: { key: 'session_id', id: 'sess-ho2-1' }
      }),
      claimSleepRecord: async () => true,
      createTerminal: async (_worktreeId, launch) => {
        if (!launch) {
          throw new Error('expected launch options')
        }
        createCallCount += 1
        if (createCallCount === 1) {
          launch.onPtySpawnDispatched?.()
          aProviderEnteredResolve()
          await new Promise<void>((resolve) => {
            releaseAProvider = resolve
          })
        } else if (createCallCount === 2) {
          launch.onPtySpawnDispatched?.()
          throw new Error('lost reply from B')
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume claim bind ignores the second arg.
        launch.onPtyCreated?.('pty-ho2-ok', {} as never)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume reads only tab fields.
        return {
          tab: {
            status: 'ready',
            ptyId: 'pty-ho2-ok',
            terminal: 'term-ho2-ok',
            parentTabId: 'tab-ho2',
            leafId: '00000000-0000-4000-8000-000000000006'
          }
        } as never
      }
    })
    vi.spyOn(f.runtime.parts.mobileTerminals, 'resumeAgentSessionInWorkspace').mockImplementation(
      (id, request) => {
        resumeMutationIds.push(request.mutationId)
        return resume.resume(id, request)
      }
    )
    let cEnteredResolve!: () => void
    const cEntered = new Promise<void>((resolve) => {
      cEnteredResolve = resolve
    })
    let releaseC!: () => void
    let showCount = 0
    const showSpy = vi
      .spyOn(f.runtime.parts.catalog, 'showManagedTerminalWorkspace')
      .mockImplementation(async () => {
        showCount += 1
        if (showCount === 3) {
          cEnteredResolve()
          await new Promise<void>((resolve) => {
            releaseC = resolve
          })
          return ws('inst-swap-c2')
        }
        return ws('inst-original')
      })

    const callC = partyOpen.handler(params, ctx).then(
      () => undefined,
      (error: unknown) => error
    )
    await cEntered
    const callA = partyOpen.handler(params, ctx)
    await aProviderEntered
    const callB = partyOpen.handler(params, ctx).then(
      () => undefined,
      (error: unknown) => error
    )
    await bScopeEntered

    releaseAProvider()
    await expect(callA).resolves.toEqual({ location: { kind: 'terminal', handle: 'term-ho2-ok' } })
    releaseBScope()
    await expect(callB).resolves.toMatchObject({ code: 'worker_reopen_failed' })
    releaseC()
    const errC = await callC
    expect(errC).toMatchObject({ code: 'checkout_identity_changed' })
    expect(errC).not.toMatchObject({ data: { effectsApplied: false } })

    showSpy.mockResolvedValue(ws('inst-original'))
    await expect(partyOpen.handler(params, ctx)).resolves.toEqual({
      location: { kind: 'terminal', handle: 'term-ho2-ok' }
    })
    expect(resumeMutationIds).toHaveLength(3)
    expect(resumeMutationIds[1]).toBe(resumeMutationIds[0])
    expect(resumeMutationIds[2]).toBe(resumeMutationIds[0])

    showSpy.mockResolvedValueOnce(ws('inst-original')).mockResolvedValueOnce(ws('inst-swap-after2'))
    let errClean: unknown
    try {
      await partyOpen.handler(params, ctx)
    } catch (error) {
      errClean = error
    }
    expect(errClean).toMatchObject({
      code: 'checkout_identity_changed',
      data: { effectsApplied: false }
    })
  })
})
