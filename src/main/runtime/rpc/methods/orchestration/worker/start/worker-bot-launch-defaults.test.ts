import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { BotSchema, type Bot } from '../../../../../../../shared/bot-types'
import {
  applyBotUpdates,
  BotCreate,
  BotUpdate
} from '../../../../../../../shared/rpc-contract/bots-params'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../../../shared/workspace/identity/workspace-scope'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY
} from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  peerCoordinatorCaller,
  type OrchestrationSessionCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { openRemoteRunLink } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import { serverStartOptions } from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import {
  recordRemoteStart,
  reserveRemotePlacement
} from '../../../../../orchestration/db/remote-owned/remote-placements'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../core'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  isStartReceipt
} from '../release/worker-release.test-fixture'
import { withBotWorkerLaunchDefaults } from './worker-bot-launch-defaults'

const BOT_SESSION_ID = testOrcaSessionId('3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d')
const BOT_ADDRESS = formatOrcaSessionAddress(BOT_SESSION_ID)
const BOT_FOLDER_WORKSPACE_ID = 'bot-home-ws'
const BOT_HOME_KEY = folderWorkspaceKey(BOT_FOLDER_WORKSPACE_ID)

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Coordinator',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'coordinator',
    folderWorkspaceId: BOT_FOLDER_WORKSPACE_ID,
    agent: 'antigravity',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: BOT_SESSION_ID,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeBotCaller(workspaceId = BOT_HOME_KEY): OrchestrationSessionCaller {
  return {
    address: BOT_ADDRESS,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: BOT_SESSION_ID,
    sessionId: BOT_SESSION_ID,
    workspaceId
  }
}

function createBotStartFixture(bots: readonly Bot[]) {
  const base = createWorkerReleaseFixture()
  const { db, runtime } = base
  const botRunId = db.createRun({
    objective: 'Bot launch defaults test Run',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: BOT_SESSION_ID
  }).id
  let seq = 0

  vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(runtime.bots, 'list').mockReturnValue([...bots])
  vi.spyOn(runtime, 'createTerminal').mockImplementation(async (_target, options) => {
    seq += 1
    return {
      handle: `term_worker_${seq}`,
      worktreeId: 'repo::worktree',
      title: options?.title ?? 'worker'
    }
  })
  vi.spyOn(runtime, 'waitForTerminal').mockImplementation(async (handle) => ({
    handle,
    condition: 'tui-idle',
    satisfied: true,
    status: 'running',
    exitCode: null
  }))
  vi.spyOn(runtime, 'waitForFreshWorkerComposer').mockImplementation(async (handle) => ({
    handle,
    condition: 'tui-idle',
    satisfied: true,
    status: 'running',
    exitCode: null
  }))
  vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockImplementation(async (handle) => ({
    handle,
    accepted: true,
    bytesWritten: 1
  }))
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) => {
    if (handle === 'term_coord') {
      return coordinatorPaneKey
    }
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match
      ? `tab_worker_${match[1]}:bbbbbbbb-bbbb-4bbb-8bbb-${match[1].padStart(12, '0')}`
      : null
  })
  vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) => {
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match
      ? `pty-worker-${match[1]}:11111111-1111-4111-8111-${match[1].padStart(12, '0')}`
      : null
  })
  vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) => {
    const paneKey = runtime.getTerminalPaneKey(handle)
    const processIncarnation = runtime.getTerminalProcessIncarnation(handle)
    if (!paneKey || !processIncarnation || handle === 'term_coord') {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only these authority fields.
    return {
      terminalHandle: handle,
      paneKey,
      processIncarnation,
      hostScope: { kind: 'local', hostId: 'local' }
    } as never
  })
  // Keep terminal mode in these tests so launchPreferences flow directly to createTerminal without spawning a structured host.
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
    supported: false,
    reason: 'wsl'
  })

  async function callStart(
    params: Record<string, unknown>,
    ctx: RpcContext = { runtime, orchestrationCaller: makeBotCaller() }
  ) {
    const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (candidate) => candidate.name === 'orchestration.workerStart'
    )
    if (!method || isStreamingMethod(method)) {
      throw new Error('orchestration.workerStart not found')
    }
    return method.handler(method.params ? method.params.parse(params) : undefined, ctx)
  }

  async function failAndRelease(taskId: string, dispatchId: string): Promise<void> {
    expect(
      db.settleWorkerReport({
        taskId,
        dispatchId,
        outcome: 'failed',
        result: 'attempt failed'
      }).action
    ).toBe('settled')
    await expect(
      base.call('orchestration.workerRelease', { dispatch: dispatchId })
    ).resolves.toMatchObject({ state: 'released' })
  }

  return { db, runtime, activeRunId: botRunId, callStart, failAndRelease }
}

describe('bot workerLaunch schema and update invariants', () => {
  it('validates workerLaunch with BotLaunchSchema and clears it on null or agent switch', () => {
    const parsedCreate = BotCreate.parse({
      name: 'Planner',
      agent: 'antigravity',
      launch: { model: 'gemini-3-flash', options: { effort: 'low' } },
      workerLaunch: { model: 'gemini-4-neon', options: { effort: 'high' } }
    })
    expect(parsedCreate.workerLaunch).toEqual({
      model: 'gemini-4-neon',
      options: { effort: 'high' }
    })

    const parsedBot = BotSchema.parse({
      ...makeBot(),
      workerLaunch: { model: 'gemini-4-neon', options: { effort: 'high' } }
    })
    expect(parsedBot.workerLaunch).toEqual({
      model: 'gemini-4-neon',
      options: { effort: 'high' }
    })

    // Malformed stored workerLaunch degrades to undefined rather than voiding the bot record.
    const malformed = BotSchema.parse({
      ...makeBot(),
      workerLaunch: { model: '' }
    })
    expect(malformed.workerLaunch).toBeUndefined()

    // Clearing via null removes workerLaunch while keeping coordinator launch intact.
    const withBoth = makeBot({
      launch: { model: 'gemini-3-flash' },
      workerLaunch: { model: 'gemini-4-neon', options: { effort: 'high' } }
    })
    const clearUpdate = BotUpdate.parse({ botId: withBoth.id, updates: { workerLaunch: null } })
    const cleared = applyBotUpdates(withBoth, clearUpdate.updates)
    expect(cleared.workerLaunch).toBeUndefined()
    expect(cleared.launch).toEqual({ model: 'gemini-3-flash' })

    // Changing agent drops stale workerLaunch from the old agent unless a new one is provided.
    const switched = applyBotUpdates(withBoth, { agent: 'claude' })
    expect(switched.agent).toBe('claude')
    expect(switched.launch).toBeUndefined()
    expect(switched.workerLaunch).toBeUndefined()

    const switchedWithReplacement = applyBotUpdates(withBoth, {
      agent: 'claude',
      workerLaunch: { model: 'opus', options: { effort: 'high' } }
    })
    expect(switchedWithReplacement.workerLaunch).toEqual({
      model: 'opus',
      options: { effort: 'high' }
    })
  })
})

describe('worker-start bot workerLaunch precedence and cross-agent safety', () => {
  let activeDb: ReturnType<typeof createBotStartFixture>['db'] | null = null

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    activeDb?.close()
    activeDb = null
    vi.restoreAllMocks()
  })

  it('applies bot workerLaunch separately from bot coordinator launch and falls back to global defaults when absent', async () => {
    const bot = makeBot({
      agent: 'antigravity',
      launch: { model: 'gemini-3-flash', options: { effort: 'low' } },
      workerLaunch: { model: 'gemini-4-neon', options: { effort: 'high' } }
    })
    const { db, runtime, activeRunId, callStart } = createBotStartFixture([bot])
    activeDb = db

    const started = await callStart({
      run: activeRunId,
      from: BOT_ADDRESS,
      spec: 'implement feature',
      worktree: 'id:repo::worktree',
      agent: 'antigravity'
    })
    expect(started).toMatchObject({
      state: 'ready',
      launch: {
        requested: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
        effective: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' }
      }
    })
    expect(vi.mocked(runtime.createTerminal).mock.calls[0]?.[1]).toMatchObject({
      startupAgent: 'antigravity',
      launchPreferences: { model: 'gemini-4-neon', effort: 'high' }
    })

    // Without workerLaunch, coordinator bot.launch must never leak into spawned workers.
    vi.mocked(runtime.bots.list).mockReturnValue([
      makeBot({
        agent: 'antigravity',
        launch: { model: 'gemini-3-flash', options: { effort: 'low' } }
      })
    ])
    const withoutWorkerLaunch = await callStart({
      run: activeRunId,
      from: BOT_ADDRESS,
      spec: 'use global defaults',
      worktree: 'id:repo::worktree',
      agent: 'antigravity'
    })
    expect(withoutWorkerLaunch).toMatchObject({
      state: 'ready',
      launch: {
        requested: { agent: 'antigravity', model: null, effort: null },
        effective: { agent: 'antigravity', model: null, effort: null }
      }
    })
    expect(vi.mocked(runtime.createTerminal).mock.calls[1]?.[1]).not.toHaveProperty(
      'launchPreferences'
    )
  })

  it('enforces precedence: explicit flags > --retry-of inheritance > bot workerLaunch > global defaults', async () => {
    const bot = makeBot({
      agent: 'claude',
      launch: { model: 'sonnet' },
      workerLaunch: { model: 'opus', options: { effort: 'high' } }
    })
    const { db, runtime, activeRunId, callStart, failAndRelease } = createBotStartFixture([bot])
    activeDb = db

    // (1) Explicit --model overrides bot workerLaunch and treats model+effort as a unit (never leaks workerLaunch effort).
    const explicitTask = db.createTask({ spec: 'explicit override task', runId: activeRunId })
    const explicitStart = await callStart({
      run: activeRunId,
      task: explicitTask.id,
      from: BOT_ADDRESS,
      worktree: 'id:repo::worktree',
      agent: 'claude',
      model: 'haiku'
    })
    if (!isStartReceipt(explicitStart)) {
      throw new Error('expected worker-start receipt')
    }
    expect(explicitStart).toMatchObject({
      state: 'ready',
      launch: {
        requested: { agent: 'claude', model: 'haiku', effort: null },
        effective: { agent: 'claude', model: 'haiku', effort: null }
      }
    })

    // Explicit --effort without --model stays refused rather than pulling model from bot.workerLaunch.
    await expect(
      callStart({
        run: activeRunId,
        from: BOT_ADDRESS,
        spec: 'effort without model',
        worktree: 'id:repo::worktree',
        agent: 'claude',
        effort: 'low'
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: '--effort requires --model.'
    })

    // (2) --retry-of inheritance beats bot.workerLaunch.
    await failAndRelease(explicitTask.id, explicitStart.dispatchId)
    const retried = await callStart({
      run: activeRunId,
      task: explicitTask.id,
      from: BOT_ADDRESS,
      retryOf: explicitStart.dispatchId
    })
    expect(retried).toMatchObject({
      state: 'ready',
      launch: {
        requested: { agent: 'claude', model: 'haiku', effort: null },
        effective: { agent: 'claude', model: 'haiku', effort: null }
      }
    })

    // Cross-agent --retry-of switching onto bot's agent drops the prior agent's model and picks up bot.workerLaunch.
    const crossTask = db.createTask({ spec: 'cross-agent retry task', runId: activeRunId })
    const codexFirst = await callStart({
      run: activeRunId,
      task: crossTask.id,
      from: BOT_ADDRESS,
      worktree: 'id:repo::worktree',
      agent: 'codex',
      model: 'gpt-5.2-codex',
      effort: 'low'
    })
    if (!isStartReceipt(codexFirst)) {
      throw new Error('expected worker-start receipt')
    }
    await failAndRelease(crossTask.id, codexFirst.dispatchId)
    const switchedRetry = await callStart({
      run: activeRunId,
      task: crossTask.id,
      from: BOT_ADDRESS,
      retryOf: codexFirst.dispatchId,
      agent: 'claude'
    })
    expect(switchedRetry).toMatchObject({
      state: 'ready',
      launch: {
        requested: { agent: 'claude', model: 'opus', effort: 'high' },
        effective: { agent: 'claude', model: 'opus', effort: 'high' }
      }
    })

    // --terminal reuse never injects bot.workerLaunch.
    const reuseTask = db.createTask({ spec: 'reuse terminal task', runId: activeRunId })
    const reused = await callStart({
      run: activeRunId,
      task: reuseTask.id,
      from: BOT_ADDRESS,
      worktree: 'id:repo::worktree',
      terminal: 'term_worker_1'
    })
    expect(reused).toMatchObject({
      state: 'ready',
      launch: { requested: { agent: null, model: null, effort: null } }
    })
    expect(runtime.createTerminal).toHaveBeenCalledTimes(4)
  })

  it('never leaks workerLaunch across different agents and respects local vs remote agent aliases', async () => {
    const agyBot = makeBot({
      agent: 'antigravity',
      workerLaunch: { model: 'gemini-4-neon', options: { effort: 'high' } }
    })
    const { db, runtime, activeRunId, callStart } = createBotStartFixture([agyBot])
    activeDb = db

    for (const otherAgent of ['claude', 'codex'] as const) {
      const started = await callStart({
        run: activeRunId,
        from: BOT_ADDRESS,
        spec: `run on ${otherAgent}`,
        worktree: 'id:repo::worktree',
        agent: otherAgent
      })
      expect(started).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: otherAgent, model: null, effort: null },
          effective: { agent: otherAgent, model: null, effort: null }
        }
      })
    }

    // Local configured alias resolving to bot.agent applies workerLaunch; alias for another agent or remote alias does not.
    vi.spyOn(runtime, 'resolveOrchestrationAgentLauncher').mockImplementation((selector) => {
      if (selector === 'my-agy') {
        return 'antigravity'
      }
      if (selector === 'my-claude') {
        return 'claude'
      }
      return undefined
    })

    const matchedAlias = withBotWorkerLaunchDefaults(runtime, db, {
      params: { from: BOT_ADDRESS, spec: 'alias', agent: 'my-agy' },
      callerSession: makeBotCaller()
    })
    expect(matchedAlias).toMatchObject({
      model: 'gemini-4-neon',
      effort: 'high',
      inheritedLaunchPreferences: 'bot'
    })

    const mismatchedAlias = withBotWorkerLaunchDefaults(runtime, db, {
      params: { from: BOT_ADDRESS, spec: 'alias', agent: 'my-claude' },
      callerSession: makeBotCaller()
    })
    expect(mismatchedAlias.model).toBeUndefined()
    expect(mismatchedAlias.effort).toBeUndefined()

    const remoteAlias = withBotWorkerLaunchDefaults(runtime, db, {
      params: { from: BOT_ADDRESS, spec: 'remote alias', on: 'remote-box', agent: 'my-agy' },
      callerSession: makeBotCaller()
    })
    expect(remoteAlias.model).toBeUndefined()
    expect(remoteAlias.effort).toBeUndefined()

    // Paired peer callers never inherit a local bot's workerLaunch.
    const peerCaller = peerCoordinatorCaller({
      conversation_id: 'conv-1',
      run_id: 'run_1',
      peer_fingerprint: 'fp',
      home_run_id: 'home_run_1',
      home_label: 'peer',
      state: 'open',
      created_at: '2026-01-01T00:00:00.000Z'
    })
    const fromPeer = withBotWorkerLaunchDefaults(runtime, db, {
      params: { from: peerCaller.address, spec: 'peer', agent: 'antigravity' },
      callerSession: peerCaller
    })
    expect(fromPeer.model).toBeUndefined()
  })

  it('pairs effort-only workerLaunch with explicit local default model and skips when no explicit default exists or on remote', () => {
    const bot = makeBot({
      agent: 'codex',
      workerLaunch: { options: { effort: 'high' } }
    })
    const { db, runtime } = createBotStartFixture([bot])
    activeDb = db

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads only agentLaunchChoices from settings.
    vi.spyOn(runtime, 'requireStore').mockReturnValue({
      getSettings: () => ({
        agentLaunchChoices: { codex: { model: 'gpt-5.2-codex' } }
      })
    } as never)

    const localWithDefault = withBotWorkerLaunchDefaults(runtime, db, {
      params: { from: BOT_ADDRESS, spec: 'effort only', agent: 'codex' },
      callerSession: makeBotCaller()
    })
    expect(localWithDefault).toMatchObject({
      model: 'gpt-5.2-codex',
      effort: 'high',
      inheritedLaunchPreferences: 'bot'
    })

    const remoteEffortOnly = withBotWorkerLaunchDefaults(runtime, db, {
      params: { from: BOT_ADDRESS, spec: 'effort only remote', on: 'srv', agent: 'codex' },
      callerSession: makeBotCaller()
    })
    expect(remoteEffortOnly.model).toBeUndefined()
    expect(remoteEffortOnly.effort).toBeUndefined()

    // Without an explicit global default model, effort-only workerLaunch does not inject bare --effort.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads only agentLaunchChoices from settings.
    vi.spyOn(runtime, 'requireStore').mockReturnValue({ getSettings: () => ({}) } as never)
    const localWithoutDefault = withBotWorkerLaunchDefaults(runtime, db, {
      params: { from: BOT_ADDRESS, spec: 'effort only no default', agent: 'codex' },
      callerSession: makeBotCaller()
    })
    expect(localWithoutDefault.model).toBeUndefined()
    expect(localWithoutDefault.effort).toBeUndefined()
  })

  it('applies bot workerLaunch to nested helpers on the same agent, defers remote-owned retries, and warns on older paired servers', async () => {
    const bot = makeBot({
      agent: 'codex',
      workerLaunch: { model: 'gpt-5.2-codex', options: { effort: 'high' } }
    })
    const { db, runtime, activeRunId, callStart } = createBotStartFixture([bot])
    activeDb = db

    // Register the bot's chat session so nested helper walks resolve the originating bot.
    const record = {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: BOT_SESSION_ID })),
      location: {
        ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: BOT_SESSION_ID }))
          .location,
        workspaceId: BOT_HOME_KEY
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession, permissions, and session lineage read only these host stubs.
    setStructuredAgentSessionHost({
      captureAgentStartDestination: () => null,
      publishBackgroundTasks: () => {},
      reads: { childLaunchPermissionMode: () => undefined },
      deps: {
        adapter: {
          runningPermissionMode: () => undefined,
          permissionModeRequiresAcquisition: () => false
        },
        store: {
          getRecord: (id: string) => (id === BOT_SESSION_ID ? record : null),
          getConversation: (id: string) =>
            id === BOT_SESSION_ID ? agentSessionConversationView(record) : null,
          listConversations: () => [agentSessionConversationView(record)]
        }
      }
    } as never)

    const parentTask = db.createTask({ spec: 'parent worker', runId: activeRunId })
    const parentDispatch = db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: BOT_SESSION_ID },
      maxDepth: 5,
      taskId: parentTask.id,
      startOptions: { agent: 'codex' }
    }).dispatch

    const sameAgentHelper = withBotWorkerLaunchDefaults(runtime, db, {
      params: { from: 'term_worker_1', spec: 'helper', agent: 'codex' },
      helperCreator: parentDispatch
    })
    expect(sameAgentHelper).toMatchObject({
      model: 'gpt-5.2-codex',
      effort: 'high',
      inheritedLaunchPreferences: 'bot'
    })

    const crossAgentHelper = withBotWorkerLaunchDefaults(runtime, db, {
      params: { from: 'term_worker_1', spec: 'helper', agent: 'claude' },
      helperCreator: parentDispatch
    })
    expect(crossAgentHelper.model).toBeUndefined()

    // Remote-owned retry on same agent keeps model/effort unset so peer retry inheritance wins if recorded,
    // while carrying botWorkerLaunchFallback so the peer still applies bot defaults if the prior had none.
    const link = openRemoteRunLink(
      db,
      activeRunId,
      { environmentId: 'env-1', name: 'remote-box', peerFingerprint: 'fp-1' },
      () => {}
    )
    const remoteTask = db.createTask({ spec: 'remote task', runId: activeRunId })
    reserveRemotePlacement(db, {
      link,
      taskId: remoteTask.id,
      requestKey: 'req-1',
      creator: { kind: 'session', orcaSessionId: BOT_SESSION_ID }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: remoteTask.id,
      dispatchId: 'ctx_remote_1',
      requestKey: 'req-1',
      agent: 'codex',
      worktreeId: 'remote-wt-1'
    })

    const remoteSameAgentRetry = withBotWorkerLaunchDefaults(runtime, db, {
      params: {
        from: BOT_ADDRESS,
        task: remoteTask.id,
        on: 'remote-box',
        retryOf: 'ctx_remote_1',
        agent: 'codex'
      },
      callerSession: makeBotCaller()
    })
    expect(remoteSameAgentRetry.model).toBeUndefined()
    expect(remoteSameAgentRetry.effort).toBeUndefined()
    expect(remoteSameAgentRetry.botWorkerLaunchFallback).toEqual({
      agent: 'codex',
      model: 'gpt-5.2-codex',
      effort: 'high'
    })
    expect(serverStartOptions(remoteSameAgentRetry)).toMatchObject({
      botWorkerLaunchFallback: {
        agent: 'codex',
        model: 'gpt-5.2-codex',
        effort: 'high'
      }
    })

    // Surrounding whitespace saved in bot.workerLaunch is trimmed so remote WorkerStartParams validation never rejects it.
    vi.mocked(runtime.bots.list).mockReturnValue([
      makeBot({
        agent: 'codex',
        workerLaunch: { model: '  gpt-5.2-codex  ', options: { effort: ' high ' } }
      })
    ])
    const trimmedRemoteRetry = withBotWorkerLaunchDefaults(runtime, db, {
      params: {
        from: BOT_ADDRESS,
        task: remoteTask.id,
        on: 'remote-box',
        retryOf: 'ctx_remote_1',
        agent: 'codex'
      },
      callerSession: makeBotCaller()
    })
    expect(trimmedRemoteRetry.botWorkerLaunchFallback).toEqual({
      agent: 'codex',
      model: 'gpt-5.2-codex',
      effort: 'high'
    })
    vi.mocked(runtime.bots.list).mockReturnValue([bot])

    // Non-peer callers cannot forge botWorkerLaunchFallback.
    await expect(
      callStart({
        run: activeRunId,
        from: BOT_ADDRESS,
        spec: 'forged fallback',
        worktree: 'id:repo::worktree',
        agent: 'codex',
        botWorkerLaunchFallback: { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' }
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message:
        'Only the paired Orca coordinating a Run sends bot worker launch fallbacks. No effects were applied.'
    })

    // On the peer server, botWorkerLaunchFallback applies when the retried dispatch recorded no model/effort,
    // yields to nonempty retry inheritance, and never crosses agents.
    const peerRun = db.admitPeerRun({
      peerFingerprint: 'fp-home',
      peerRun: { conversationId: 'conv-peer', runId: 'home-run-1', label: 'home' }
    })
    const peerCaller = peerCoordinatorCaller(peerRun)
    const fallback = { agent: 'codex' as const, model: 'gpt-5.2-codex', effort: 'high' }

    const bareTask = db.createTask({ spec: 'bare prior task', runId: peerRun.run_id })
    const bareFirst = await callStart(
      {
        run: peerRun.run_id,
        task: bareTask.id,
        from: peerCaller.address,
        worktree: 'id:repo::worktree',
        agent: 'codex'
      },
      { runtime, orchestrationCaller: peerCaller }
    )
    if (!isStartReceipt(bareFirst)) {
      throw new Error('expected peer worker-start receipt')
    }
    expect(
      db.settleWorkerReport({
        taskId: bareTask.id,
        dispatchId: bareFirst.dispatchId,
        outcome: 'failed',
        result: 'failed without model'
      }).action
    ).toBe('settled')
    const bareRetry = await callStart(
      {
        run: peerRun.run_id,
        task: bareTask.id,
        from: peerCaller.address,
        worktree: 'id:repo::worktree',
        retryOf: bareFirst.dispatchId,
        agent: 'codex',
        botWorkerLaunchFallback: fallback
      },
      { runtime, orchestrationCaller: peerCaller }
    )
    expect(bareRetry).toMatchObject({
      state: 'ready',
      launch: {
        requested: { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' },
        effective: { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' }
      }
    })

    const pinnedTask = db.createTask({ spec: 'pinned prior task', runId: peerRun.run_id })
    const pinnedFirst = await callStart(
      {
        run: peerRun.run_id,
        task: pinnedTask.id,
        from: peerCaller.address,
        worktree: 'id:repo::worktree',
        agent: 'codex',
        model: 'gpt-5.1-codex',
        effort: 'low'
      },
      { runtime, orchestrationCaller: peerCaller }
    )
    if (!isStartReceipt(pinnedFirst)) {
      throw new Error('expected pinned peer worker-start receipt')
    }
    expect(
      db.settleWorkerReport({
        taskId: pinnedTask.id,
        dispatchId: pinnedFirst.dispatchId,
        outcome: 'failed',
        result: 'failed with pinned model'
      }).action
    ).toBe('settled')
    const pinnedRetry = await callStart(
      {
        run: peerRun.run_id,
        task: pinnedTask.id,
        from: peerCaller.address,
        worktree: 'id:repo::worktree',
        retryOf: pinnedFirst.dispatchId,
        agent: 'codex',
        botWorkerLaunchFallback: fallback
      },
      { runtime, orchestrationCaller: peerCaller }
    )
    expect(pinnedRetry).toMatchObject({
      state: 'ready',
      launch: {
        requested: { agent: 'codex', model: 'gpt-5.1-codex', effort: 'low' },
        effective: { agent: 'codex', model: 'gpt-5.1-codex', effort: 'low' }
      }
    })

    const mismatchedPeerFallback = withBotWorkerLaunchDefaults(runtime, db, {
      params: {
        from: peerCaller.address,
        spec: 'cross-agent peer fallback',
        agent: 'claude',
        botWorkerLaunchFallback: fallback
      },
      callerSession: peerCaller
    })
    expect(mismatchedPeerFallback.model).toBeUndefined()

    // Older paired server without worker-launch-preferences capability drops bot defaults with a bot-specific warning.
    vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue({
      environmentId: 'env-old',
      name: 'old-server',
      peerFingerprint: 'fp-old',
      pairingRevision: 1
    })
    vi.spyOn(runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    vi.spyOn(runtime, 'callOrchestrationWorkerServer').mockImplementation(
      async (_envId, method, params) => {
        if (method === 'status.get') {
          return {
            runtimeId: 'rt_old_server',
            capabilities: [
              ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
              ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY
            ]
          }
        }
        if (method === 'orchestration.federationAttachStart') {
          const dispatchId =
            typeof params === 'object' && params !== null && 'dispatchId' in params
              ? String(params.dispatchId)
              : 'ctx_unknown'
          expect(params).toMatchObject({ model: undefined, effort: undefined })
          return {
            dispatchId,
            state: 'ready',
            runtimeEpoch: 'rt_old_server',
            worktreeId: 'remote-wt-2',
            terminalHandle: 'term_remote_1'
          }
        }
        throw new Error(`unexpected method ${method}`)
      }
    )

    const remoteResult = await callStart(
      {
        run: activeRunId,
        from: BOT_ADDRESS,
        spec: 'run remotely',
        on: 'old-server',
        worktree: 'id:remote-wt-2',
        agent: 'codex'
      },
      {
        runtime,
        orchestrationCaller: makeBotCaller(),
        orchestrationMutation: {
          method: 'orchestration.workerStart',
          callerFingerprint: 'bot-caller',
          requestId: 'req-remote-bot-default',
          payloadHash: 'hash-remote-bot-default'
        }
      }
    )
    expect(remoteResult).toMatchObject({
      state: 'ready',
      warning:
        'not applying bot worker default model gpt-5.2-codex / effort high: Connected server old-server does not support worker model or effort overrides.'
    })
  })
})
