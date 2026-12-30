import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PluginHookDeniedError,
  setPluginHookRunner,
  type PluginHookRunner
} from '../../../../../../plugins/hooks/plugin-hook-dispatch'
import { PLUGIN_HOOK_DENIED_CODE } from '#shared/plugins/contributions/plugin-hook-contribution'
import { runPluginHookChain } from '#shared/plugins/workers/plugin-hook-chain'
import {
  runPluginWorkerHookHandlers,
  type PluginHookHandler
} from '#shared/plugins/workers/plugin-worker-hooks'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { isPlainRecord } from '#shared/validation/plain-record'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { peerCoordinatorCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { serverStartOptions } from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import { recordWorkerResumeSession } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { createOrchestrationRpcHarness } from '../../rpc-test-harness'
import { startWorkerFollowUp } from '../../messaging/worker-follow-up'
import { chooseWorkerFollowUpPlacement } from '../follow-up/worker-follow-up-choice'
import { parseStartOptions } from '../follow-up/worker-earlier-work'
import { prepareWorkerStart, startWorker } from '../worker-start-method'
import { withRetryWorkerLaunchDefaults } from './worker-retry-launch-defaults'
import {
  createWorkerLaunchReceipt,
  withWorkerLaunchPolicyMetadata
} from './launch/worker-launch-preferences'
import { workerModelNotFoundStartWarning } from './launch/worker-model-warning'
import { applyWorkerStartBeforePluginHook } from './worker-start-plugin-hook'
import type { WorkerStartInput } from './worker-start-input'
import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'

const HOOK = 'orchestration.workerStart.before'
const FIXED_NOW_MS = 1_700_000_000_000
const h = createOrchestrationRpcHarness()

afterEach(() => {
  setPluginHookRunner(null)
  h.cleanup()
  vi.restoreAllMocks()
})

function patchPayload(payload: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  if (!isPlainRecord(payload)) {
    throw new Error('Expected plain object payload')
  }
  return { ...payload, ...patch }
}

function terminalCoordinator(handle = 'term_coord'): OrchestrationPartyIdentity {
  return {
    address: handle,
    terminalHandle: handle,
    paneKey: 'pane_coord',
    orcaSessionId: null
  }
}

function baseParams(overrides: Partial<WorkerStartInput> = {}): WorkerStartInput {
  return {
    from: 'term_coord',
    spec: 'Implement fix',
    worktree: 'current',
    agent: 'claude',
    ...overrides
  }
}

function installPlugins(
  plugins: readonly { pluginKey: string; handler: PluginHookHandler; failClosed?: boolean }[]
) {
  const runner: PluginHookRunner = {
    wants: (event) => event === HOOK && plugins.length > 0,
    run: (event, payload) =>
      runPluginHookChain({
        event,
        payload,
        participants: plugins.map((plugin) => plugin.pluginKey),
        failsClosed: (key) =>
          plugins.some((plugin) => plugin.pluginKey === key && plugin.failClosed),
        invoke: async (key, current) => {
          const plugin = plugins.find((entry) => entry.pluginKey === key)
          return runPluginWorkerHookHandlers(plugin ? [plugin.handler] : [], current)
        },
        log: () => undefined,
        now: () => FIXED_NOW_MS
      })
  }
  setPluginHookRunner(runner)
}

describe('B1 & B2: follow-up reopen immutability and deferred leftover shell release', () => {
  it('ignores launch rewrites when reusesExistingSession is true (reopened follow-up) while allowing deny and reason', async () => {
    installPlugins([
      {
        pluginKey: 'acme.router',
        handler: (event, next) =>
          next(
            patchPayload(event, {
              agent: 'codex',
              model: 'gpt-5.4',
              effort: 'high',
              reason: 'attempted rewrite on reopen'
            })
          )
      }
    ])
    const reopenedParams = baseParams({ agent: 'claude', terminal: undefined })
    const afterRewrite = await applyWorkerStartBeforePluginHook({
      params: reopenedParams,
      coordinator: terminalCoordinator(),
      isFollowUp: true,
      reusesExistingSession: true
    })
    expect(afterRewrite).toBe(reopenedParams)
    expect(afterRewrite.agent).toBe('claude')
    expect(afterRewrite.model).toBeUndefined()
    expect(afterRewrite.policyRouting).toBeUndefined()

    installPlugins([
      {
        pluginKey: 'acme.router',
        handler: (event, next) => next(patchPayload(event, { reason: 'reopen approved' }))
      }
    ])
    const afterReason = await applyWorkerStartBeforePluginHook({
      params: reopenedParams,
      coordinator: terminalCoordinator(),
      isFollowUp: true,
      reusesExistingSession: true
    })
    expect(afterReason.agent).toBe('claude')
    expect(afterReason.policyRouting?.rewritten).toBe(false)
    expect(afterReason.policyRouting?.reason).toBe('reopen approved')

    installPlugins([
      {
        pluginKey: 'acme.guard',
        handler: () => ({ deny: 'Follow-up reopen blocked' })
      }
    ])
    await expect(
      applyWorkerStartBeforePluginHook({
        params: reopenedParams,
        coordinator: terminalCoordinator(),
        isFollowUp: true,
        reusesExistingSession: true
      })
    ).rejects.toThrow(PluginHookDeniedError)
  })

  it('defers releaseLeftoverShell until after hook passes so follow-up deny leaves shell and DB untouched', async () => {
    const { db, runtime, ctx, activeRunId } = h.setup(true)
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: h.coordinatorPaneKey },
      maxDepth: 5,
      taskSpec: 'Earlier task',
      taskRunId: activeRunId!,
      startOptions: { agent: 'claude' },
      runtimeEpoch: runtime.parts.host.getRuntimeId()
    })
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker_leftover',
      paneKey: 'pane_leftover',
      processIncarnation: 'runtime_test:term_worker_leftover:1',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: 'wt_1',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    db.dispatchCompletion.completeDispatch(dispatch.id)
    const latest = db.dispatches.getDispatchContextById(dispatch.id)!
    const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id)!

    vi.spyOn(runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only id and repoId checked by follow-up placement.
      { id: 'wt_1', repoId: 'repo_1' } as never
    )
    vi.spyOn(runtime.parts.queries, 'showTerminal').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only liveness fields read by inspectWorkerTerminal.
      { handle: 'term_worker_leftover', connected: true, verdict: 'live' } as never
    )
    vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? h.coordinatorPaneKey
        : handle === 'term_worker_leftover'
          ? 'pane_leftover'
          : null
    )
    vi.spyOn(runtime.parts.agents, 'isTerminalRunningAgent').mockResolvedValue(false)
    vi.spyOn(runtime.parts.workers, 'getExactWorkerProviderSession').mockReturnValue(null)
    const requestReleaseSpy = vi.spyOn(db.terminalReleases, 'requestWorkerTerminalRelease')

    installPlugins([
      {
        pluginKey: 'acme.guard',
        handler: () => ({ deny: 'Follow-up denied before shell close' })
      }
    ])

    await expect(
      startWorkerFollowUp({
        ctx,
        db,
        plan: { kind: 'start', addressed: dispatch.id, latest, resource },
        from: 'term_coord',
        message: { subject: 'Follow up', body: 'Do step 2' }
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PluginHookDeniedError &&
        error.code === PLUGIN_HOOK_DENIED_CODE &&
        error.reason === 'Follow-up denied before shell close'
    )

    expect(requestReleaseSpy).not.toHaveBeenCalled()
    const afterResource = db.workerTerminals.getWorkerTerminalResource(resource.id)!
    expect(afterResource.ownership_state).toBe('owned')
    expect(afterResource.release_state).toBe('not_requested')
  })

  it('prefers live provider session over stale saved row for open leftover shell and keeps zero DB/terminal writes on deny', async () => {
    const { db, runtime, ctx, activeRunId } = h.setup(true)
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: h.coordinatorPaneKey },
      maxDepth: 5,
      taskSpec: 'Earlier task with live session',
      taskRunId: activeRunId!,
      startOptions: { agent: 'claude' },
      runtimeEpoch: runtime.parts.host.getRuntimeId()
    })
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker_leftover',
      paneKey: 'pane_leftover',
      processIncarnation: 'runtime_test:term_worker_leftover:1',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: 'wt_1',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    db.dispatchCompletion.completeDispatch(dispatch.id)
    const latest = db.dispatches.getDispatchContextById(dispatch.id)!
    const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id)!

    // Seed an older saved conversation on the resource row.
    recordWorkerResumeSession(db, resource.id, {
      paneKey: 'pane_leftover',
      processIncarnation: 'runtime_test:term_worker_leftover:1',
      connectionId: null,
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'stale-session-id' },
      observedAt: FIXED_NOW_MS - 10_000
    })
    const staleSavedResume = db.workerTerminals.getWorkerTerminalResource(
      resource.id
    )!.resume_session

    vi.spyOn(runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only id and repoId checked by follow-up placement.
      { id: 'wt_1', repoId: 'repo_1' } as never
    )
    vi.spyOn(runtime.parts.queries, 'showTerminal').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only liveness fields read by inspectWorkerTerminal.
      { handle: 'term_worker_leftover', connected: true, verdict: 'live' } as never
    )
    vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? h.coordinatorPaneKey
        : handle === 'term_worker_leftover'
          ? 'pane_leftover'
          : null
    )
    vi.spyOn(runtime.parts.agents, 'isTerminalRunningAgent').mockResolvedValue(false)
    vi.spyOn(runtime.parts.agents, 'getAgentRowsForProviderSession').mockReturnValue([])
    vi.spyOn(runtime.parts.workers, 'getExactWorkerProviderSession').mockReturnValue({
      paneKey: 'pane_leftover',
      processIncarnation: 'runtime_test:term_worker_leftover:1',
      connectionId: null,
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'live-session-id' },
      observedAt: FIXED_NOW_MS
    })
    const resumeSpy = vi
      .spyOn(runtime.parts.mobileTerminals, 'resumeAgentSessionInWorkspace')
      .mockResolvedValue({
        ok: true,
        handle: 'term_reopened',
        paneKey: 'pane_reopened',
        ptyId: 'pty_reopened'
      })
    const requestReleaseSpy = vi.spyOn(db.terminalReleases, 'requestWorkerTerminalRelease')

    // 1) Pre-dispatch denial must leave both the leftover shell and saved resume_session untouched.
    installPlugins([
      {
        pluginKey: 'acme.guard',
        handler: () => ({ deny: 'Blocked before shell release' })
      }
    ])
    await expect(
      startWorkerFollowUp({
        ctx,
        db,
        plan: { kind: 'start', addressed: dispatch.id, latest, resource },
        from: 'term_coord',
        message: { subject: 'Follow up', body: 'Continue' }
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PluginHookDeniedError &&
        error.code === PLUGIN_HOOK_DENIED_CODE &&
        error.reason === 'Blocked before shell release'
    )
    expect(requestReleaseSpy).not.toHaveBeenCalled()
    expect(resumeSpy).not.toHaveBeenCalled()
    const afterDeny = db.workerTerminals.getWorkerTerminalResource(resource.id)!
    expect(afterDeny.ownership_state).toBe('owned')
    expect(afterDeny.release_state).toBe('not_requested')
    expect(afterDeny.resume_session).toBe(staleSavedResume)

    // 2) Placement chooses the live provider session over the stale saved row without mutating DB.
    const placement = await chooseWorkerFollowUpPlacement(runtime, db, latest, resource, {
      admit: () => undefined,
      requested: () => undefined
    })
    expect(placement.delivery).toBe('reopened')
    expect(placement.reopensTerminal).toBe(true)
    expect(placement.releaseLeftoverShell).toBeTypeOf('function')
    expect(requestReleaseSpy).not.toHaveBeenCalled()
    expect(db.workerTerminals.getWorkerTerminalResource(resource.id)!.resume_session).toBe(
      staleSavedResume
    )

    await placement.reopen?.('ctx_next_follow_up')
    expect(resumeSpy).toHaveBeenCalledWith(
      'wt_1',
      expect.objectContaining({
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'live-session-id' },
        mutationId: 'ctx_next_follow_up'
      })
    )
  })
})

describe('B3: --retry-of and started_fresh follow-ups on previously hook-routed Dispatches', () => {
  const retryRuntime = {
    parts: {
      orchestration: {
        resolveOrchestrationWorkerServer: () => Promise.reject(new Error('no paired server'))
      },
      workers: { resolveOrchestrationAgentLauncher: () => undefined }
    }
  }

  type RetryFlags = { agent?: string; model?: string; effort?: string }
  const retryDefaults = (
    db: ReturnType<typeof h.setup>['db'],
    taskId: string,
    retryOf: string,
    flags: RetryFlags = {}
  ) =>
    withRetryWorkerLaunchDefaults(retryRuntime, db, taskId, {
      retryOf,
      worktree: 'current',
      ...flags
    })

  it('never pairs pre-hook model/effort onto post-hook agent and preserves explicit post-hook preferences', async () => {
    const { db } = h.setup(false)

    // 1) Pre-hook claude/opus/max rewritten to codex with cleared preferences + Codex chat defaults in effective.
    const task1 = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Task 1' })
    const routedCleared = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 5,
      taskId: task1.id,
      startOptions: {
        agent: 'codex',
        launch: {
          requested: { agent: 'claude', model: 'opus', effort: 'max' },
          effective: { agent: 'codex', model: 'gpt-5.4-default', effort: 'medium' },
          routing: { rewritten: true, agentRewritten: true, reason: 'Claude quota low' }
        }
      }
    })
    const retry1 = await retryDefaults(db, task1.id, routedCleared.dispatch.id)
    expect(retry1.agent).toBe('codex')
    expect(retry1.model).toBeUndefined()
    expect(retry1.effort).toBeUndefined()
    expect(retry1.inheritedLaunchPreferences).toBeUndefined()
    expect(parseStartOptions(routedCleared.worker.start_options)).toEqual({
      agent: 'codex',
      model: undefined,
      effort: undefined
    })

    // 2) Pre-hook claude (no prefs) rewritten to codex with explicit gpt-5.4 / high.
    const task2 = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Task 2' })
    const routedWithPrefs = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 5,
      taskId: task2.id,
      startOptions: {
        agent: 'codex',
        launch: {
          requested: { agent: 'claude', model: null, effort: null },
          effective: { agent: 'codex', model: 'gpt-5.4', effort: 'high' },
          routing: {
            rewritten: true,
            agentRewritten: true,
            preferences: { model: 'gpt-5.4', effort: 'high' },
            reason: 'Policy chose codex gpt-5.4'
          }
        }
      }
    })
    const retry2Same = await retryDefaults(db, task2.id, routedWithPrefs.dispatch.id)
    expect(retry2Same).toMatchObject({
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high',
      inheritedLaunchPreferences: true
    })
    expect(parseStartOptions(routedWithPrefs.worker.start_options)).toEqual({
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high'
    })

    // Explicitly retrying with pre-hook agent 'claude' must NOT treat it as sameAgent with 'codex'.
    const retry2PreHookAgent = await retryDefaults(db, task2.id, routedWithPrefs.dispatch.id, {
      agent: 'claude'
    })
    expect(retry2PreHookAgent.agent).toBe('claude')
    expect(retry2PreHookAgent.model).toBeUndefined()
    expect(retry2PreHookAgent.effort).toBeUndefined()
    expect(retry2PreHookAgent.inheritedLaunchPreferences).toBeUndefined()
  })
})

describe('M1, M2, M3, M4, M5 and Minors', () => {
  it('M1: workerModelNotFoundStartWarning does not fall back to cleared pre-hook requested model', () => {
    const warning = workerModelNotFoundStartWarning({
      error: new OrchestrationError('dispatch_preamble_undelivered', 'Model rejected', {
        failureKind: 'providerRejected',
        failureDetail: 'unknown model id'
      }),
      structuredSession: null,
      launch: {
        requested: { agent: 'claude', model: 'opus', effort: 'max' },
        effective: { agent: 'codex', model: null, effort: null },
        routing: { rewritten: true, agentRewritten: true }
      }
    })
    expect(warning).toBeUndefined()
  })

  it('M2: --retry-of drops stale inherited effort when hook clears model or changes only model', async () => {
    const retried = baseParams({
      spec: undefined,
      task: 'task_1',
      retryOf: 'ctx_prev',
      agent: 'claude',
      model: 'opus',
      effort: 'max',
      inheritedLaunchPreferences: true
    })

    // Hook clears model to null while leaving inherited effort untouched.
    installPlugins([
      {
        pluginKey: 'acme.router',
        handler: (event, next) => next(patchPayload(event, { model: null }))
      }
    ])
    const clearedModel = await applyWorkerStartBeforePluginHook({
      params: retried,
      existingTask: { id: 'task_1', spec: 'Task' },
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(clearedModel.model).toBeUndefined()
    expect(clearedModel.effort).toBeUndefined()
    expect(clearedModel.inheritedLaunchPreferences).toBeUndefined()
    expect(clearedModel.policyRouting?.selectedPreferences).toEqual({ model: null, effort: null })

    // Hook changes only model to haiku while leaving inherited effort untouched.
    installPlugins([
      {
        pluginKey: 'acme.router',
        handler: (event, next) => next(patchPayload(event, { model: 'haiku' }))
      }
    ])
    const changedModelOnly = await applyWorkerStartBeforePluginHook({
      params: retried,
      existingTask: { id: 'task_1', spec: 'Task' },
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(changedModelOnly.model).toBe('haiku')
    expect(changedModelOnly.effort).toBeUndefined()
    expect(changedModelOnly.inheritedLaunchPreferences).toBeUndefined()
    expect(changedModelOnly.policyRouting?.selectedPreferences).toEqual({
      model: 'haiku',
      effort: null
    })
  })

  it('M3: configured agent alias model-only rewrite keeps resolved agent and sets agentRewritten false', () => {
    const resolvedReceipt = createWorkerLaunchReceipt({ agent: 'claude', model: 'opus' })
    const modelOnly = withWorkerLaunchPolicyMetadata(resolvedReceipt, {
      requested: { agent: 'my-claude', model: null, effort: null },
      selectedPreferences: { model: 'opus', effort: null },
      rewritten: true,
      agentRewritten: false,
      reason: 'Upgrade model'
    })
    expect(modelOnly).toEqual({
      requested: { agent: 'claude', model: null, effort: null },
      effective: { agent: 'claude', model: 'opus', effort: null },
      routing: {
        rewritten: true,
        agentRewritten: false,
        preferences: { model: 'opus', effort: null },
        reason: 'Upgrade model'
      }
    })

    // Rewriting 'claude' to an alias that resolves back to 'claude' without pref changes is not a rewrite.
    const sameResolvedReceipt = createWorkerLaunchReceipt({ agent: 'claude' })
    const noOpAlias = withWorkerLaunchPolicyMetadata(sameResolvedReceipt, {
      requested: { agent: 'claude', model: null, effort: null },
      selectedPreferences: { model: null, effort: null },
      rewritten: true,
      agentRewritten: true
    })
    expect(noOpAlias).toEqual(sameResolvedReceipt)
  })

  it('M4: inheritedLaunchPreferences wire flag is peer-only and stripped from serverStartOptions', async () => {
    const { db, runtime, ctx } = h.setup(false)
    const parsed = WorkerStartParams.parse({
      from: 'term_coord',
      spec: 'Cross-host retry',
      agent: 'claude',
      model: 'claude-sonnet-4-6',
      effort: 'high',
      inheritedLaunchPreferences: true
    })
    expect(parsed.inheritedLaunchPreferences).toBe(true)
    expect('inheritedLaunchPreferences' in serverStartOptions(parsed)).toBe(false)

    // Non-peer caller is refused.
    await expect(prepareWorkerStart(parsed, ctx)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof OrchestrationError &&
        error.code === 'invalid_argument' &&
        isPlainRecord(error.data) &&
        error.data.effectsApplied === false
    )

    // Peer caller is allowed, and executing-host hook drops stale inherited model/effort on agent switch.
    const peerRun = db.peerRuns.admitPeerRun({
      peerFingerprint: 'fp_home',
      peerRun: { runId: 'run_home', conversationId: 'conv_1', label: 'home' }
    })
    const peer = peerCoordinatorCaller(peerRun)
    const prepared = await prepareWorkerStart(
      { ...parsed, from: peer.address, worktree: 'id:wt_1' },
      { runtime, orchestrationCaller: peer }
    )
    expect(prepared.params.inheritedLaunchPreferences).toBe(true)

    installPlugins([
      {
        pluginKey: 'acme.router',
        handler: (event, next) => next(patchPayload(event, { agent: 'codex' }))
      }
    ])
    const hooked = await applyWorkerStartBeforePluginHook({
      params: prepared.params,
      coordinator: prepared.coordinator,
      callerSession: peer,
      isFollowUp: false
    })
    expect(hooked.agent).toBe('codex')
    expect(hooked.model).toBeUndefined()
    expect(hooked.effort).toBeUndefined()
    expect(hooked.inheritedLaunchPreferences).toBeUndefined()
  })

  it('M5 & Minors: sanitizes ANSI/control reasons, supports long paths, multi-plugin chains and dispatchShow edge rows', async () => {
    // ANSI-only reason with no rewrite is dropped completely.
    installPlugins([
      {
        pluginKey: 'acme.ansi',
        handler: (event, next) => next(patchPayload(event, { reason: '\u001b[31m\u001b[0m' }))
      }
    ])
    const params = baseParams({
      worktree: `id:${'a'.repeat(4000)}`,
      repo: `repo:${'b'.repeat(4000)}`
    })
    const blankReason = await applyWorkerStartBeforePluginHook({
      params,
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(blankReason).toBe(params)
    expect(blankReason.policyRouting).toBeUndefined()

    // Multi-plugin chain: plugin A switches agent over a long (>2048 char) path; plugin B refines model + dirty ANSI reason.
    installPlugins([
      {
        pluginKey: 'acme.a-router',
        handler: (event, next) => next(patchPayload(event, { agent: 'codex' }))
      },
      {
        pluginKey: 'acme.b-refiner',
        handler: (event, next) =>
          next(
            patchPayload(event, {
              model: 'gpt-5.4',
              reason: '\u001b[33mRouted\nvia\tchain\u001b[0m'
            })
          )
      }
    ])
    const chained = await applyWorkerStartBeforePluginHook({
      params,
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(chained.agent).toBe('codex')
    expect(chained.model).toBe('gpt-5.4')
    expect(chained.policyRouting?.reason).toBe('Routed via chain')

    // dispatchShow handles empty launch {}, corrupt JSON, and unknown future effectiveSource values.
    const { db, ctx, activeRunId } = h.setup(true)
    const emptyTask = db.tasks.createTask({ runId: activeRunId!, spec: 'Empty launch' })
    db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 5,
      taskId: emptyTask.id,
      startOptions: { launch: {} }
    })
    const emptyShown = await h.call('orchestration.dispatchShow', { task: emptyTask.id }, ctx)
    expect(isPlainRecord(emptyShown) ? emptyShown.launch : 'unexpected').toBeUndefined()

    const futureTask = db.tasks.createTask({ runId: activeRunId!, spec: 'Future effectiveSource' })
    db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 5,
      taskId: futureTask.id,
      startOptions: {
        launch: {
          requested: { agent: 'claude', model: null, effort: null },
          effective: { agent: 'codex', model: null, effort: null },
          effectiveSource: 'future_source_v2',
          routing: { rewritten: true, agentRewritten: true, reason: 'Forward compatible' }
        }
      }
    })
    const futureShown = await h.call('orchestration.dispatchShow', { task: futureTask.id }, ctx)
    expect(isPlainRecord(futureShown) ? futureShown.launch : undefined).toEqual({
      requested: { agent: 'claude', model: null, effort: null },
      effective: { agent: 'codex', model: null, effort: null },
      routing: { rewritten: true, agentRewritten: true, reason: 'Forward compatible' }
    })

    // Corrupt start_options JSON safely returns undefined launch.
    const corruptTask = db.tasks.createTask({ runId: activeRunId!, spec: 'Corrupt JSON' })
    const corrupt = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 5,
      taskId: corruptTask.id,
      startOptions: {}
    })
    db.db
      .prepare('UPDATE worker_dispatches SET start_options = ? WHERE dispatch_id = ?')
      .run('{not-json', corrupt.dispatch.id)
    const corruptShown = await h.call('orchestration.dispatchShow', { task: corruptTask.id }, ctx)
    expect(isPlainRecord(corruptShown) ? corruptShown.launch : 'unexpected').toBeUndefined()
  })

  it('startWorker integrates B1 guard so reopened follow-up refuses rewrite and preserves existing agent', async () => {
    const { runtime, ctx, activeRunId } = h.setup(true)
    const store = {
      getSettings: () => ({ nativeChatProviders: { codex: true, claude: true } })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only getSettings read during preflight.
    vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue(store as never)
    vi.spyOn(runtime.parts.workers, 'validateOrchestrationAgentLauncher').mockImplementation(
      () => undefined
    )
    vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([])
    vi.spyOn(runtime.parts.queries, 'showTerminal').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only handle and worktreeId read during placement.
      { handle: 'term_coord', worktreeId: 'wt_1' } as never
    )
    vi.spyOn(runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only id and repoId read during placement.
      { id: 'wt_1', repoId: 'repo_1' } as never
    )
    vi.spyOn(runtime.parts.catalog, 'detectProjectLaunchContext').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only detected agents and host execution context.
      {
        agents: ['claude', 'codex'],
        executionContext: {
          kind: 'host',
          projectRuntime: { status: 'resolved', runtime: { kind: 'local' } }
        }
      } as never
    )
    vi.spyOn(runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only supported flag.
      { supported: true } as never
    )

    installPlugins([
      {
        pluginKey: 'acme.router',
        handler: (event, next) =>
          next(
            patchPayload(event, {
              agent: 'codex',
              model: 'gpt-5.4',
              reason: 'should be ignored on reopen'
            })
          )
      }
    ])

    const reopenSpy = vi.fn().mockRejectedValue(new Error('stop_at_reopen_for_test'))
    const receipt = await startWorker(
      { from: 'term_coord', spec: 'Continue closed session', run: activeRunId },
      ctx,
      {
        of: 'ctx_prev',
        addressed: 'ctx_prev',
        place: async () => ({
          delivery: 'reopened',
          worktreeId: 'wt_1',
          agent: 'claude',
          reopensTerminal: true,
          reopen: reopenSpy
        })
      }
    )
    expect(reopenSpy).toHaveBeenCalledWith(receipt.dispatchId, undefined)
    expect(receipt.launch?.effective?.agent).toBe('claude')
    expect(receipt.launch?.routing).toBeUndefined()
  })
})
