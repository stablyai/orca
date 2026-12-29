import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PluginHookDeniedError,
  setPluginHookRunner,
  type PluginHookRunner
} from '../../../../../../plugins/hooks/plugin-hook-dispatch'
import {
  PLUGIN_HOOK_DENIED_CODE,
  PLUGIN_HOOK_NAMES,
  PLUGIN_HOOK_SINCE
} from '#shared/plugins/contributions/plugin-hook-contribution'
import { PLUGIN_HOOK_SPECS } from '#shared/plugins/events/plugin-hook-payloads'
import { runPluginHookChain } from '#shared/plugins/workers/plugin-hook-chain'
import {
  runPluginWorkerHookHandlers,
  type PluginHookHandler
} from '#shared/plugins/workers/plugin-worker-hooks'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { createOrchestrationRpcHarness } from '../../rpc-test-harness'
import { startWorker } from '../worker-start-method'
import {
  createPendingWorkerLaunchReceipt,
  createWorkerLaunchReceipt,
  resolveFederatedWorkerLaunchReceipt,
  structuredWorkerLaunchReceipt,
  withWorkerLaunchPolicyMetadata
} from './launch/worker-launch-preferences'
import { mergeWorkerLaunchObservation } from '../../../../../orchestration/workers/launch/worker-launch-observation'
import { applyWorkerStartBeforePluginHook } from './worker-start-plugin-hook'
import type { WorkerStartInput } from './worker-start-input'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import { isPlainRecord } from '#shared/validation/plain-record'

const HOOK = 'orchestration.workerStart.before'
const FIXED_NOW_MS = 1_700_000_000_000
const SESSION_ID = testOrcaSessionId('hook-coord-session')

const h = createOrchestrationRpcHarness()

function patchPayload(payload: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  if (!isPlainRecord(payload)) {
    throw new Error('Expected plain object payload')
  }
  return { ...payload, ...patch }
}

afterEach(() => {
  setPluginHookRunner(null)
  h.cleanup()
  vi.restoreAllMocks()
})

function baseParams(overrides: Partial<WorkerStartInput> = {}): WorkerStartInput {
  return {
    from: 'term_coord',
    spec: 'Implement feature',
    worktree: 'current',
    agent: 'claude',
    ...overrides
  }
}

function terminalCoordinator(handle = 'term_coord'): OrchestrationPartyIdentity {
  return {
    address: handle,
    terminalHandle: handle,
    paneKey: 'pane_coord',
    orcaSessionId: null
  }
}

function installChainRunner(options: {
  participants: readonly string[]
  failsClosed?: (pluginKey: string) => boolean
  deadlineMs?: number
  invoke: (pluginKey: string, payload: unknown, timeoutMs: number) => Promise<unknown>
}) {
  const logs: { pluginKey: string; line: string }[] = []
  const runner: PluginHookRunner = {
    wants: (event) => event === HOOK && options.participants.length > 0,
    run: (event, payload) =>
      runPluginHookChain({
        event,
        payload,
        participants: options.participants,
        failsClosed: options.failsClosed,
        deadlineMs: options.deadlineMs,
        invoke: options.invoke,
        log: (pluginKey, line) => logs.push({ pluginKey, line }),
        now: () => FIXED_NOW_MS
      })
  }
  setPluginHookRunner(runner)
  return { logs }
}

function installHandlerRunner(options: {
  pluginKey: string
  handler: PluginHookHandler
  failClosed?: boolean
}) {
  return installChainRunner({
    participants: [options.pluginKey],
    failsClosed: () => options.failClosed === true,
    invoke: async (_key, payload) => runPluginWorkerHookHandlers([options.handler], payload)
  })
}

describe('orchestration.workerStart.before hook registration', () => {
  it('registers the hook with mutable launch fields and deny result schema', () => {
    expect(PLUGIN_HOOK_NAMES).toContain(HOOK)
    expect(PLUGIN_HOOK_SINCE[HOOK]).toBe('1.4.329')
    expect(PLUGIN_HOOK_SPECS[HOOK].mutable).toEqual(['agent', 'model', 'effort', 'reason'])
    expect(PLUGIN_HOOK_SPECS[HOOK].result).not.toBeNull()
  })
})

describe('applyWorkerStartBeforePluginHook', () => {
  it('takes the zero-overhead fast path when no plugin subscribes', async () => {
    const run = vi.fn()
    setPluginHookRunner({ wants: () => false, run })
    const params = baseParams()
    const result = await applyWorkerStartBeforePluginHook({
      params,
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(result).toBe(params)
    expect(run).not.toHaveBeenCalled()
  })

  it('passes through unchanged when hook makes no edits and gives no reason', async () => {
    installChainRunner({
      participants: ['acme.router'],
      invoke: async (_key, payload) => ({ decision: 'continue', payload })
    })
    const params = baseParams({ model: 'sonnet', effort: 'high' })
    const result = await applyWorkerStartBeforePluginHook({
      params,
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(result).toBe(params)
    expect(result.policyRouting).toBeUndefined()
  })

  it('records routing reason on pass-through when hook sets only reason', async () => {
    installChainRunner({
      participants: ['acme.router'],
      invoke: async (_key, payload) => ({
        decision: 'continue',
        payload: patchPayload(payload, { reason: 'Claude quota healthy' })
      })
    })
    const params = baseParams({ agent: 'claude', model: 'sonnet' })
    const result = await applyWorkerStartBeforePluginHook({
      params,
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(result.agent).toBe('claude')
    expect(result.model).toBe('sonnet')
    expect(result.policyRouting).toEqual({
      requested: { agent: 'claude', model: 'sonnet', effort: null },
      selectedPreferences: { model: 'sonnet', effort: null },
      rewritten: false,
      agentRewritten: false,
      reason: 'Claude quota healthy'
    })
  })

  it('rewrites agent, model, effort and reason while preserving pre-hook requested selection', async () => {
    installChainRunner({
      participants: ['acme.router'],
      invoke: async (_key, payload) => ({
        decision: 'continue',
        payload: patchPayload(payload, {
          agent: 'codex',
          model: 'gpt-5.4',
          effort: 'high',
          reason: 'Claude session quota at 96%'
        })
      })
    })
    const params = baseParams({ agent: 'claude', model: 'opus', effort: 'max' })
    const result = await applyWorkerStartBeforePluginHook({
      params,
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(result.agent).toBe('codex')
    expect(result.model).toBe('gpt-5.4')
    expect(result.effort).toBe('high')
    expect(result.policyRouting).toEqual({
      requested: { agent: 'claude', model: 'opus', effort: 'max' },
      selectedPreferences: { model: 'gpt-5.4', effort: 'high' },
      rewritten: true,
      agentRewritten: true,
      reason: 'Claude session quota at 96%'
    })
  })

  it('fills in agent when caller omits --agent while preserving requested.agent as null', async () => {
    installChainRunner({
      participants: ['acme.router'],
      invoke: async (_key, payload) => {
        expect(isPlainRecord(payload) ? payload.agent : undefined).toBeNull()
        return {
          decision: 'continue',
          payload: patchPayload(payload, {
            agent: 'codex',
            reason: 'Default policy selected codex'
          })
        }
      }
    })
    const params = baseParams({ agent: undefined })
    const result = await applyWorkerStartBeforePluginHook({
      params,
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(result.agent).toBe('codex')
    expect(result.policyRouting).toEqual({
      requested: { agent: null, model: null, effort: null },
      selectedPreferences: { model: null, effort: null },
      rewritten: true,
      agentRewritten: true,
      reason: 'Default policy selected codex'
    })
  })

  it('ignores non-mutable payload changes enforced by runPluginHookChain', async () => {
    installChainRunner({
      participants: ['acme.router'],
      invoke: async (_key, payload) => ({
        decision: 'continue',
        payload: patchPayload(payload, {
          spec: 'tampered spec',
          worktree: 'new-top-level',
          agent: 'codex'
        })
      })
    })
    const params = baseParams({ spec: 'original spec', worktree: 'current', agent: 'claude' })
    const result = await applyWorkerStartBeforePluginHook({
      params,
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(result.spec).toBe('original spec')
    expect(result.worktree).toBe('current')
    expect(result.agent).toBe('codex')
  })

  it('throws PluginHookDeniedError with denied_by_plugin code when hook returns deny', async () => {
    installHandlerRunner({
      pluginKey: 'acme.guard',
      handler: () => ({ deny: 'Budget exhausted for today' })
    })
    await expect(
      applyWorkerStartBeforePluginHook({
        params: baseParams(),
        coordinator: terminalCoordinator(),
        isFollowUp: false
      })
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof PluginHookDeniedError &&
        error.code === PLUGIN_HOOK_DENIED_CODE &&
        error.event === HOOK &&
        error.pluginKey === 'acme.guard' &&
        error.reason === 'Budget exhausted for today'
      )
    })
  })

  it('fails open on error when onError is pass (default) and fails closed when onError is deny', async () => {
    installChainRunner({
      participants: ['acme.flaky'],
      failsClosed: () => false,
      invoke: async () => {
        throw new Error('upstream policy endpoint unreachable')
      }
    })
    const params = baseParams({ agent: 'claude' })
    const passed = await applyWorkerStartBeforePluginHook({
      params,
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(passed).toBe(params)

    installChainRunner({
      participants: ['acme.strict-guard'],
      failsClosed: () => true,
      invoke: async () => {
        throw new Error('policy service down')
      }
    })
    await expect(
      applyWorkerStartBeforePluginHook({
        params,
        coordinator: terminalCoordinator(),
        isFollowUp: false
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PluginHookDeniedError &&
        error.code === PLUGIN_HOOK_DENIED_CODE &&
        error.pluginKey === 'acme.strict-guard' &&
        error.reason.includes('policy service down')
    )
  })

  it('allows deny on --terminal reuse but ignores agent/model/effort rewrites', async () => {
    installChainRunner({
      participants: ['acme.router'],
      invoke: async (_key, payload) => ({
        decision: 'continue',
        payload: patchPayload(payload, {
          agent: 'codex',
          model: 'gpt-5.4',
          effort: 'high',
          reason: 'attempted rewrite on reused terminal'
        })
      })
    })
    const reused = baseParams({ agent: undefined, terminal: 'term_worker_1' })
    const afterRewrite = await applyWorkerStartBeforePluginHook({
      params: reused,
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(afterRewrite).toBe(reused)
    expect(afterRewrite.agent).toBeUndefined()
    expect(afterRewrite.model).toBeUndefined()
    expect(afterRewrite.effort).toBeUndefined()
    expect(afterRewrite.policyRouting).toBeUndefined()

    installChainRunner({
      participants: ['acme.router'],
      invoke: async (_key, payload) => ({
        decision: 'continue',
        payload: patchPayload(payload, { reason: 'reuse approved' })
      })
    })
    const afterReasonOnly = await applyWorkerStartBeforePluginHook({
      params: reused,
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(afterReasonOnly.agent).toBeUndefined()
    expect(afterReasonOnly.policyRouting).toEqual({
      requested: { agent: null, model: null, effort: null },
      selectedPreferences: { model: null, effort: null },
      rewritten: false,
      agentRewritten: false,
      reason: 'reuse approved'
    })

    installHandlerRunner({
      pluginKey: 'acme.guard',
      handler: () => ({ deny: 'Terminal reuse blocked' })
    })
    await expect(
      applyWorkerStartBeforePluginHook({
        params: reused,
        coordinator: terminalCoordinator(),
        isFollowUp: false
      })
    ).rejects.toThrow(PluginHookDeniedError)
  })

  it('clears inheritedLaunchPreferences and stale cross-agent model/effort on --retry-of agent rewrite', async () => {
    const retried = baseParams({
      spec: undefined,
      task: 'task_1',
      retryOf: 'ctx_prev',
      agent: 'claude',
      model: 'opus',
      effort: 'max',
      inheritedLaunchPreferences: true
    })

    // Pass-through preserves inheritedLaunchPreferences and inherited model/effort.
    installChainRunner({
      participants: ['acme.router'],
      invoke: async (_key, payload) => ({ decision: 'continue', payload })
    })
    const passed = await applyWorkerStartBeforePluginHook({
      params: retried,
      existingTask: { id: 'task_1', spec: 'Retry this task' },
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(passed.inheritedLaunchPreferences).toBe(true)
    expect(passed.model).toBe('opus')
    expect(passed.effort).toBe('max')

    // Rewriting agent without setting model/effort clears inheritedLaunchPreferences AND stale Claude model/effort.
    installChainRunner({
      participants: ['acme.router'],
      invoke: async (_key, payload) => ({
        decision: 'continue',
        payload: patchPayload(payload, { agent: 'codex', reason: 'rate limited' })
      })
    })
    const switchedAgentOnly = await applyWorkerStartBeforePluginHook({
      params: retried,
      existingTask: { id: 'task_1', spec: 'Retry this task' },
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(switchedAgentOnly.agent).toBe('codex')
    expect(switchedAgentOnly.model).toBeUndefined()
    expect(switchedAgentOnly.effort).toBeUndefined()
    expect(switchedAgentOnly.inheritedLaunchPreferences).toBeUndefined()
    expect(switchedAgentOnly.policyRouting).toEqual({
      requested: { agent: 'claude', model: 'opus', effort: 'max' },
      selectedPreferences: { model: null, effort: null },
      rewritten: true,
      agentRewritten: true,
      reason: 'rate limited'
    })

    // Rewriting agent + model without setting effort keeps new model and drops stale inherited effort.
    installChainRunner({
      participants: ['acme.router'],
      invoke: async (_key, payload) => ({
        decision: 'continue',
        payload: patchPayload(payload, {
          agent: 'codex',
          model: 'gpt-5.4'
        })
      })
    })
    const switchedAgentAndModel = await applyWorkerStartBeforePluginHook({
      params: retried,
      existingTask: { id: 'task_1', spec: 'Retry this task' },
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(switchedAgentAndModel.agent).toBe('codex')
    expect(switchedAgentAndModel.model).toBe('gpt-5.4')
    expect(switchedAgentAndModel.effort).toBeUndefined()
    expect(switchedAgentAndModel.inheritedLaunchPreferences).toBeUndefined()

    // Rewriting agent + model + effort keeps both explicit overrides and clears inheritedLaunchPreferences.
    installChainRunner({
      participants: ['acme.router'],
      invoke: async (_key, payload) => ({
        decision: 'continue',
        payload: patchPayload(payload, {
          agent: 'codex',
          model: 'gpt-5.4',
          effort: 'high'
        })
      })
    })
    const switchedAll = await applyWorkerStartBeforePluginHook({
      params: retried,
      existingTask: { id: 'task_1', spec: 'Retry this task' },
      coordinator: terminalCoordinator(),
      isFollowUp: false
    })
    expect(switchedAll.agent).toBe('codex')
    expect(switchedAll.model).toBe('gpt-5.4')
    expect(switchedAll.effort).toBe('high')
    expect(switchedAll.inheritedLaunchPreferences).toBeUndefined()
  })

  it('classifies callerKind accurately and passes existingTask spec and isFollowUp', async () => {
    const seen: unknown[] = []
    installChainRunner({
      participants: ['acme.observer'],
      invoke: async (_key, payload) => {
        seen.push(payload)
        return { decision: 'continue', payload }
      }
    })
    const sessionCaller: OrchestrationEntryCaller = {
      sessionId: SESSION_ID,
      orcaSessionId: SESSION_ID,
      address: `orca_session_id:${SESSION_ID}`,
      terminalHandle: null,
      paneKey: null,
      workspaceId: 'wt_1'
    }
    await applyWorkerStartBeforePluginHook({
      params: baseParams({ spec: undefined, task: 'task_9', repo: 'repo_1', baseBranch: 'main' }),
      existingTask: { id: 'task_9', spec: 'Persisted task spec' },
      coordinator: sessionCaller,
      callerSession: sessionCaller,
      isFollowUp: true
    })
    await applyWorkerStartBeforePluginHook({
      params: baseParams(),
      coordinator: null,
      isFollowUp: false
    })
    expect(seen[0]).toMatchObject({
      spec: 'Persisted task spec',
      taskId: 'task_9',
      repo: 'repo_1',
      baseBranch: 'main',
      isFollowUp: true,
      callerKind: 'session'
    })
    expect(seen[1]).toMatchObject({
      isFollowUp: false,
      callerKind: 'unknown'
    })
  })
})

describe('launch receipt policy metadata persistence helpers', () => {
  it('preserves pre-hook requested selection and routing through structured and observation merges', () => {
    const postHookReceipt = createWorkerLaunchReceipt({
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high'
    })
    const receipt = withWorkerLaunchPolicyMetadata(postHookReceipt, {
      requested: { agent: null, model: null, effort: null },
      selectedPreferences: { model: 'gpt-5.4', effort: 'high' },
      rewritten: true,
      agentRewritten: true,
      reason: 'Selected codex for omitted --agent'
    })
    expect(receipt).toEqual({
      requested: { agent: null, model: null, effort: null },
      effective: { agent: 'codex', model: 'gpt-5.4', effort: 'high' },
      routing: {
        rewritten: true,
        agentRewritten: true,
        preferences: { model: 'gpt-5.4', effort: 'high' },
        reason: 'Selected codex for omitted --agent'
      }
    })

    const chatReceipt = structuredWorkerLaunchReceipt(receipt, {
      model: 'gpt-5.4',
      effort: 'high'
    })
    expect(chatReceipt.requested.agent).toBeNull()
    expect(chatReceipt.routing).toEqual({
      rewritten: true,
      agentRewritten: true,
      preferences: { model: 'gpt-5.4', effort: 'high' },
      reason: 'Selected codex for omitted --agent'
    })

    const merged = JSON.parse(
      mergeWorkerLaunchObservation(JSON.stringify({ agent: 'codex', launch: receipt }), chatReceipt)
    )
    expect(merged.launch.requested.agent).toBeNull()
    expect(merged.launch.effective).toEqual({ agent: 'codex', model: 'gpt-5.4', effort: 'high' })
    expect(merged.launch.routing).toEqual({
      rewritten: true,
      agentRewritten: true,
      preferences: { model: 'gpt-5.4', effort: 'high' },
      reason: 'Selected codex for omitted --agent'
    })
  })

  it('preserves effective post-hook agent and pre-hook requested agent on federated starts', () => {
    const policyRouting = {
      requested: { agent: 'claude', model: null, effort: null },
      selectedPreferences: { model: null, effort: null },
      rewritten: true,
      agentRewritten: true,
      reason: 'Fallback to codex'
    }
    const postHookPending = createPendingWorkerLaunchReceipt({ agent: 'codex' })
    const resolved = withWorkerLaunchPolicyMetadata(
      resolveFederatedWorkerLaunchReceipt(undefined, postHookPending, true),
      policyRouting
    )
    expect(resolved).toEqual({
      requested: { agent: 'claude', model: null, effort: null },
      effective: { agent: 'codex', model: null, effort: null },
      routing: { rewritten: true, agentRewritten: true, reason: 'Fallback to codex' }
    })
  })
})

describe('startWorker integration with orchestration.workerStart.before', () => {
  it('denies before binding a Run, creating a Task or inserting a Dispatch', async () => {
    const { db, runtime, ctx } = h.setup(false)
    const runsBefore = db.db.prepare('SELECT COUNT(*) AS n FROM runs').get()
    installHandlerRunner({
      pluginKey: 'acme.guard',
      handler: () => ({ deny: 'No workers during freeze' })
    })

    await expect(
      startWorker(
        {
          from: 'term_coord',
          spec: 'Refactor parser',
          worktree: 'current',
          agent: 'claude'
        },
        ctx
      )
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PluginHookDeniedError &&
        error.code === PLUGIN_HOOK_DENIED_CODE &&
        error.reason === 'No workers during freeze'
    )

    expect(db.db.prepare('SELECT COUNT(*) AS n FROM runs').get()).toEqual(runsBefore)
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM dispatch_contexts').get()).toEqual({ n: 0 })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM worker_dispatches').get()).toEqual({ n: 0 })
    expect(runtime.parts.orchestration.getOrchestrationDb()).toBe(db)
  })

  it('re-evaluates chat vs terminal mode after agent rewrite and surfaces launch in dispatchShow', async () => {
    const { db, runtime, ctx } = h.setup(true)
    const store = {
      getSettings: () => ({
        nativeChatProviders: { codex: true, claude: false }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only getSettings read during worker-start preflight.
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only detected agents and host execution context read by preflight.
      {
        agents: ['codex', 'claude'],
        executionContext: {
          kind: 'host',
          projectRuntime: { status: 'resolved', runtime: { kind: 'local' } }
        }
      } as never
    )
    vi.spyOn(runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the supported flag checked by mode preflight.
      { supported: true } as never
    )
    // Stop cleanly right after Dispatch creation during placement so we observe the persisted receipt.
    vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockRejectedValue(
      new Error('stop_after_dispatch_for_test')
    )
    vi.spyOn(runtime.parts.launches, 'createTerminal').mockRejectedValue(
      new Error('stop_after_dispatch_for_test')
    )

    // 1) Caller asks for claude (terminal-only in settings), hook rewrites to codex (chat-enabled).
    installHandlerRunner({
      pluginKey: 'acme.router',
      handler: (event, next) =>
        next(
          patchPayload(event, {
            agent: 'codex',
            reason: 'Claude quota low'
          })
        )
    })
    const chatReceipt = await startWorker(
      {
        from: 'term_coord',
        spec: 'Upgrade to chat-capable agent',
        worktree: 'current',
        agent: 'claude'
      },
      ctx
    )
    expect(chatReceipt.mode?.mode).toBe('structured')
    expect(chatReceipt.launch).toEqual({
      requested: { agent: 'claude', model: null, effort: null },
      effective: { agent: 'codex', model: null, effort: null },
      routing: { rewritten: true, agentRewritten: true, reason: 'Claude quota low' }
    })

    // dispatchShow surfaces the persisted launch receipt with requested, effective, and routing.
    const shown = await h.call('orchestration.dispatchShow', { task: chatReceipt.taskId }, ctx)
    expect(isPlainRecord(shown) ? shown.launch : undefined).toEqual({
      requested: { agent: 'claude', model: null, effort: null },
      effective: { agent: 'codex', model: null, effort: null },
      routing: { rewritten: true, agentRewritten: true, reason: 'Claude quota low' }
    })

    // 2) Caller omits --agent; hook supplies codex while preserving requested.agent = null.
    installHandlerRunner({
      pluginKey: 'acme.router',
      handler: (event, next) =>
        next(
          patchPayload(event, {
            agent: 'codex',
            reason: 'Policy chose default agent'
          })
        )
    })
    const omittedAgentReceipt = await startWorker(
      { from: 'term_coord', spec: 'Start with policy-supplied agent', worktree: 'current' },
      ctx
    )
    expect(omittedAgentReceipt.mode?.mode).toBe('structured')
    expect(omittedAgentReceipt.launch).toEqual({
      requested: { agent: null, model: null, effort: null },
      effective: { agent: 'codex', model: null, effort: null },
      routing: { rewritten: true, agentRewritten: true, reason: 'Policy chose default agent' }
    })

    // 3) Caller asks for codex (chat-enabled), hook rewrites to claude (terminal-only in settings).
    installHandlerRunner({
      pluginKey: 'acme.router',
      handler: (event, next) =>
        next(
          patchPayload(event, {
            agent: 'claude',
            reason: 'Codex saturated'
          })
        )
    })
    const terminalReceipt = await startWorker(
      {
        from: 'term_coord',
        spec: 'Downgrade to terminal agent',
        worktree: 'current',
        agent: 'codex'
      },
      ctx
    )
    expect(terminalReceipt.mode?.mode).toBe('terminal')
    expect(terminalReceipt.launch).toEqual({
      requested: { agent: 'codex', model: null, effort: null },
      effective: { agent: 'claude', model: null, effort: null },
      routing: { rewritten: true, agentRewritten: true, reason: 'Codex saturated' }
    })
    expect(db.workerDispatches.getWorkerDispatch(terminalReceipt.dispatchId)).toBeDefined()
  })
})
