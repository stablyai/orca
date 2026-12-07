import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { refuse } from '../../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionConversationView } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { Bot } from '../../../../../../../shared/bot-types'
import type { GlobalSettings } from '../../../../../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import { makeTestBot } from '../../../../../../bots/bot.test-fixture'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import {
  peerCoordinatorCaller,
  type OrchestrationSessionCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import {
  serverStartOptions,
  startRemoteOwnedWorker
} from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../core'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  isStartReceipt
} from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'
import { withBotWorkerLaunchDefaults } from './worker-bot-launch-defaults'

const BOT_SESSION = testOrcaSessionId('9a2e4a1b-9c3f-4e8a-8b12-3f4a5b6c7d8f')
const BOT_ADDRESS = formatOrcaSessionAddress(BOT_SESSION)
const BOT_HOME_FOLDER_ID = 'bot-home-1'
const BOT_HOME_WORKSPACE = `folder:${BOT_HOME_FOLDER_ID}`

function botCaller(): OrchestrationSessionCaller {
  return {
    address: BOT_ADDRESS,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: BOT_SESSION,
    sessionId: BOT_SESSION,
    workspaceId: BOT_HOME_WORKSPACE
  }
}

async function runStructuredBotStart(args: {
  bot: Bot
  workerAgent: TuiAgent
  model?: string
  effort?: string
  settings?: Partial<
    Pick<
      GlobalSettings,
      'nativeChatSessionOptions' | 'nativeChatPermissionMode' | 'agentLaunchChoices'
    >
  >
}): Promise<Readonly<Record<string, string>> | undefined> {
  const { db, runtime } = createWorkerReleaseFixture()
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: BOT_SESSION })),
    provider: args.bot.agent,
    permissionMode: 'full-access' as const,
    location: {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: BOT_SESSION })).location,
      workspaceId: BOT_HOME_WORKSPACE
    }
  }
  const create = vi.fn<StructuredAgentSessionHost['create']>().mockResolvedValue({
    ok: false,
    refusal: refuse(
      'agent_session_operation_invalid',
      { reason: 'requestMalformed' },
      'Test stops at chat creation.'
    )
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the settings read by worker and chat seeding.
  vi.spyOn(runtime, 'requireStore').mockReturnValue({
    getSettings: () => ({
      nativeChatPermissionMode: 'full-access',
      ...args.settings,
      nativeChatProviders: { [args.workerAgent]: true }
    })
  } as never)
  vi.spyOn(runtime.bots, 'list').mockReturnValue([args.bot])
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({ supported: true })
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope, agent: provider }) => ({
      envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
      provider,
      agent: provider,
      runtimeKind: 'native',
      location: { ...record.location, workspaceId: 'repo::worktree' },
      accountHome: record.accountHome,
      options: runtime.structuredAgentSessionLaunchSeedOptions(provider)
    })
  )
  const host = {
    create,
    captureAgentStartDestination: () => null,
    publishBackgroundTasks: () => {},
    reads: { childLaunchPermissionMode: () => undefined },
    deps: {
      adapter: {
        runningPermissionMode: () => undefined,
        permissionModeRequiresAcquisition: () => false
      },
      store: {
        getRecord: (id: string) => (id === BOT_SESSION ? record : null),
        getConversation: (id: string) =>
          id === BOT_SESSION ? agentSessionConversationView(record) : null,
        listConversations: () => [agentSessionConversationView(record)],
        getOperationRow: () => null
      },
      agents: {
        definition: (provider: string) =>
          structuredAgentRuntimeMetadata(provider)?.definition ?? null
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub ends the launch at host create and supplies the reads made before it.
  setStructuredAgentSessionHost(host as never)
  try {
    const receipt = await startWorker(
      {
        from: BOT_ADDRESS,
        worktree: 'id:repo::worktree',
        spec: 'Do work',
        agent: args.workerAgent,
        ...(args.model ? { model: args.model } : {}),
        ...(args.effort ? { effort: args.effort } : {})
      },
      { runtime, orchestrationCaller: botCaller() }
    )
    expect(receipt).toMatchObject({ mode: { mode: 'structured' } })
    expect(create).toHaveBeenCalledTimes(1)
    return create.mock.lastCall?.[1].options
  } finally {
    setStructuredAgentSessionHost(null)
    db.close()
    vi.restoreAllMocks()
  }
}

function createTerminalBotRetryFixture(bot: Bot) {
  const base = createWorkerReleaseFixture()
  const { db, runtime, activeRunId } = base
  let seq = 0

  vi.spyOn(runtime.bots, 'list').mockReturnValue([bot])
  vi.spyOn(runtime, 'createTerminal').mockImplementation(async (_target, options) => {
    seq += 1
    return {
      handle: `term_worker_${seq}`,
      worktreeId: 'repo::worktree',
      title: options?.title ?? 'worker'
    }
  })
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) => {
    if (handle === 'term_coord') {
      return coordinatorPaneKey
    }
    const id = /^term_worker_(\d+)$/.exec(handle)?.[1]
    return id ? `tab_worker_${id}:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb${id.padStart(2, '0')}` : null
  })
  vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) => {
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match ? `pty-worker-${match[1]}:11111111-1111-4111-8111-111111111111` : null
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
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
    supported: false,
    reason: 'wsl'
  })

  async function callStart(params: Record<string, unknown>, ctx: RpcContext) {
    const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (candidate) => candidate.name === 'orchestration.workerStart'
    )
    if (!method || isStreamingMethod(method)) {
      throw new Error('orchestration.workerStart not found')
    }
    return method.handler(method.params ? method.params.parse(params) : undefined, ctx)
  }

  async function releaseWorker(dispatchId: string): Promise<void> {
    await expect(
      base.call('orchestration.workerRelease', { dispatch: dispatchId })
    ).resolves.toMatchObject({ state: 'released' })
  }

  return { db, runtime, activeRunId, callStart, releaseWorker }
}

describe('worker-start per-bot workerLaunch resolution precedence', () => {
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
  })

  it('applies bot workerLaunch when worker uses bot agent with no explicit model or effort', async () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'antigravity',
      launch: { model: 'gemini-3-flash', options: { effort: 'low' } },
      workerLaunch: { model: 'gemini-4-neon', options: { effort: 'high' } }
    })

    const options = await runStructuredBotStart({
      bot,
      workerAgent: 'antigravity',
      settings: {
        agentLaunchChoices: {
          antigravity: { model: 'gemini-global', options: { effort: 'low' } }
        }
      }
    })

    expect(options).toEqual({
      model: 'gemini-4-neon',
      effort: 'high',
      permissionMode: 'full-access'
    })
  })

  it('overlays options-only bot workerLaunch onto global model defaults for structured workers', async () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'claude',
      workerLaunch: { options: { effort: 'high' } }
    })

    const options = await runStructuredBotStart({
      bot,
      workerAgent: 'claude',
      settings: {
        nativeChatSessionOptions: {
          claude: {
            model: 'claude-sonnet-4-6',
            valuesByModel: { 'claude-sonnet-4-6': { effort: 'low' } }
          }
        }
      }
    })

    expect(options).toEqual({
      model: 'claude-sonnet-4-6',
      effort: 'high',
      permissionMode: 'full-access'
    })
  })

  it('lets explicit --model and --effort win over bot workerLaunch without leaking workerLaunch effort', async () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'claude',
      workerLaunch: { model: 'claude-opus-4-6', options: { effort: 'high' } }
    })

    const withBoth = await runStructuredBotStart({
      bot,
      workerAgent: 'claude',
      model: 'claude-sonnet-4-6',
      effort: 'low'
    })
    expect(withBoth).toEqual({
      model: 'claude-sonnet-4-6',
      effort: 'low',
      permissionMode: 'full-access'
    })

    const modelOnly = await runStructuredBotStart({
      bot,
      workerAgent: 'claude',
      model: 'haiku'
    })
    expect(modelOnly).toEqual({
      model: 'haiku',
      permissionMode: 'full-access'
    })
  })

  it('skips bot workerLaunch when worker explicitly starts on a different agent', async () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'antigravity',
      workerLaunch: { model: 'gemini-4-neon', options: { effort: 'high' } }
    })

    const options = await runStructuredBotStart({
      bot,
      workerAgent: 'codex',
      settings: {
        nativeChatSessionOptions: {
          codex: {
            model: 'gpt-6.2-terra',
            valuesByModel: { 'gpt-6.2-terra': { effort: 'medium' } }
          }
        }
      }
    })

    expect(options).toEqual({
      model: 'gpt-6.2-terra',
      effort: 'medium',
      permissionMode: 'full-access'
    })
  })

  it('falls back to global defaults when workerLaunch is absent and ignores coordinator launch', async () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'claude',
      launch: { model: 'claude-haiku-4-5', options: { effort: 'low' } }
    })

    const options = await runStructuredBotStart({
      bot,
      workerAgent: 'claude',
      settings: {
        nativeChatSessionOptions: {
          claude: {
            model: 'claude-sonnet-4-6',
            valuesByModel: { 'claude-sonnet-4-6': { effort: 'medium' } }
          }
        }
      }
    })

    expect(options).toEqual({
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      permissionMode: 'full-access'
    })
  })

  it('lets --retry-of inherit prior model and effort over bot workerLaunch, and skips workerLaunch on cross-agent retry', async () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'claude',
      workerLaunch: { model: 'opus', options: { effort: 'high' } }
    })
    const { db, runtime, callStart, releaseWorker } = createTerminalBotRetryFixture(bot)
    try {
      const caller = botCaller()
      const ctx: RpcContext = { runtime, orchestrationCaller: caller }

      const first = await callStart(
        {
          spec: 'retry over workerLaunch',
          from: BOT_ADDRESS,
          worktree: 'id:repo::worktree',
          agent: 'claude',
          model: 'sonnet',
          effort: 'low'
        },
        ctx
      )
      if (!isStartReceipt(first) || !('taskId' in first) || typeof first.taskId !== 'string') {
        throw new Error('expected first start receipt')
      }
      expect(first.state).toBe('ready')
      db.settleWorkerReport({
        taskId: first.taskId,
        dispatchId: first.dispatchId,
        outcome: 'failed',
        result: 'failed'
      })
      await releaseWorker(first.dispatchId)

      const retried = await callStart(
        {
          task: first.taskId,
          from: BOT_ADDRESS,
          retryOf: first.dispatchId
        },
        ctx
      )
      expect(retried).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'claude', model: 'sonnet', effort: 'low' },
          effective: { agent: 'claude', model: 'sonnet', effort: 'low' }
        }
      })

      const codexFirst = await callStart(
        {
          spec: 'cross-agent retry',
          from: BOT_ADDRESS,
          worktree: 'id:repo::worktree',
          agent: 'codex'
        },
        ctx
      )
      if (
        !isStartReceipt(codexFirst) ||
        !('taskId' in codexFirst) ||
        typeof codexFirst.taskId !== 'string'
      ) {
        throw new Error('expected codex start receipt')
      }
      expect(codexFirst).toMatchObject({ state: 'ready' })
      expect(
        db.settleWorkerReport({
          taskId: codexFirst.taskId,
          dispatchId: codexFirst.dispatchId,
          outcome: 'failed',
          result: 'failed'
        }).action
      ).toBe('settled')
      await releaseWorker(codexFirst.dispatchId)

      const codexRetried = await callStart(
        {
          task: codexFirst.taskId,
          from: BOT_ADDRESS,
          retryOf: codexFirst.dispatchId
        },
        ctx
      )
      expect(codexRetried).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'codex', model: null, effort: null },
          effective: { agent: 'codex', model: null, effort: null }
        }
      })
    } finally {
      db.close()
    }
  })

  it('keeps chat-only Claude effort out of CLI validation while preserving it for structured starts and strict explicit overrides', async () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'claude',
      workerLaunch: { model: 'opus', options: { effort: 'ultracode' } }
    })

    const structuredOptions = await runStructuredBotStart({
      bot,
      workerAgent: 'claude'
    })
    expect(structuredOptions).toEqual({
      model: 'opus',
      effort: 'ultracode',
      permissionMode: 'full-access'
    })

    const { db, runtime, callStart } = createTerminalBotRetryFixture(bot)
    try {
      const ctx: RpcContext = { runtime, orchestrationCaller: botCaller() }
      const terminalStart = await callStart(
        {
          spec: 'terminal with chat-only effort in bot workerLaunch',
          from: BOT_ADDRESS,
          worktree: 'id:repo::worktree',
          agent: 'claude'
        },
        ctx
      )
      expect(terminalStart).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'claude', model: 'opus', effort: null },
          effective: { agent: 'claude', model: 'opus', effort: null }
        }
      })
      expect(vi.mocked(runtime.createTerminal).mock.calls[0]?.[1]).toMatchObject({
        startupAgent: 'claude',
        launchPreferences: { model: 'opus' }
      })

      await expect(
        callStart(
          {
            spec: 'explicit chat-only effort override still rejected',
            from: BOT_ADDRESS,
            worktree: 'id:repo::worktree',
            agent: 'claude',
            model: 'opus',
            effort: 'ultracode'
          },
          ctx
        )
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: 'Agent claude model opus does not support effort ultracode.'
      })
    } finally {
      db.close()
    }
  })

  it('skips bot workerLaunch for agents without worker launch preference support while keeping explicit validation strict', async () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'gemini',
      workerLaunch: { model: 'gemini-2.5-pro' }
    })

    const structuredOptions = await runStructuredBotStart({
      bot,
      workerAgent: 'gemini'
    })
    expect(structuredOptions).toEqual({ permissionMode: 'full-access' })

    const { db, runtime, callStart } = createTerminalBotRetryFixture(bot)
    try {
      const ctx: RpcContext = { runtime, orchestrationCaller: botCaller() }
      const terminalStart = await callStart(
        {
          spec: 'flag-free gemini worker start',
          from: BOT_ADDRESS,
          worktree: 'id:repo::worktree',
          agent: 'gemini'
        },
        ctx
      )
      expect(terminalStart).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'gemini', model: null, effort: null },
          effective: { agent: 'gemini', model: null, effort: null }
        }
      })
      expect(vi.mocked(runtime.createTerminal).mock.calls[0]?.[1]).not.toHaveProperty(
        'launchPreferences'
      )

      await expect(
        callStart(
          {
            spec: 'explicit gemini model still rejected',
            from: BOT_ADDRESS,
            worktree: 'id:repo::worktree',
            agent: 'gemini',
            model: 'gemini-2.5-pro'
          },
          ctx
        )
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message:
          'Agent gemini does not support launch-time model selection. Omit --model to run the model from its own config.'
      })
    } finally {
      db.close()
    }
  })

  it('preserves remote-owned retry model and effort ahead of bot workerLaunch and propagates effort-only defaults to terminal and remote starts', async () => {
    const botWithModel = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'claude',
      workerLaunch: { model: 'opus', options: { effort: 'high' } }
    })
    const home = createTerminalBotRetryFixture(botWithModel)
    const peer = createTerminalBotRetryFixture(makeTestBot({ agent: 'codex' }))
    try {
      vi.spyOn(peer.runtime, 'showManagedTerminalWorkspace').mockResolvedValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only workspace id.
        { id: 'remote-worktree' } as never
      )
      vi.spyOn(home.runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
      vi.spyOn(home.runtime, 'readMachineName').mockReturnValue('home-mac')
      vi.spyOn(home.runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue({
        environmentId: 'env_owned_peer',
        name: 'owned-peer',
        peerFingerprint: 'peer_fp_owned',
        homePeerFingerprint: 'home_fp',
        pairingRevision: 1
      })
      vi.spyOn(home.runtime, 'callOrchestrationWorkerServer').mockImplementation(
        async (_envId, method, payload, _timeoutMs, meta) => {
          if (method === 'status.get') {
            return {
              runtimeId: 'rt_owned_peer',
              capabilities: [
                ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
                ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
                ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
              ]
            }
          }
          const caller = peerCoordinatorCaller(
            peer.db.admitPeerRun({
              peerFingerprint: 'home_fp',
              peerRun: meta!.orchestrationPeerRun!
            })
          )
          const record = typeof payload === 'object' && payload !== null ? payload : {}
          return peer.callStart(
            { ...record, from: caller.address },
            { runtime: peer.runtime, orchestrationCaller: caller }
          )
        }
      )

      const homeCtx = { runtime: home.runtime, orchestrationCaller: botCaller() }
      const first = await startRemoteOwnedWorker(
        home.runtime,
        WorkerStartParams.parse({
          spec: 'remote-owned prior worker',
          from: BOT_ADDRESS,
          on: 'owned-peer',
          worktree: 'id:remote-worktree',
          agent: 'claude',
          model: 'sonnet',
          effort: 'low'
        }),
        homeCtx,
        'req_bot_remote_first'
      )
      if (!isStartReceipt(first) || !('taskId' in first) || typeof first.taskId !== 'string') {
        throw new Error('expected remote-owned start receipt')
      }
      expect(first.state).toBe('ready')
      peer.db.settleWorkerReport({
        taskId: first.taskId,
        dispatchId: first.dispatchId,
        outcome: 'failed',
        result: 'remote failed'
      })
      await peer.releaseWorker(first.dispatchId)
      home.db.db.prepare("UPDATE tasks SET status = 'failed' WHERE id = ?").run(first.taskId)

      const retried = await startRemoteOwnedWorker(
        home.runtime,
        WorkerStartParams.parse({
          task: first.taskId,
          from: BOT_ADDRESS,
          retryOf: first.dispatchId,
          on: 'owned-peer',
          worktree: 'id:remote-worktree'
        }),
        homeCtx,
        'req_bot_remote_retry'
      )
      expect(retried).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'claude', model: 'sonnet', effort: 'low' },
          effective: { agent: 'claude', model: 'sonnet', effort: 'low' }
        }
      })
      expect(vi.mocked(peer.runtime.createTerminal).mock.calls[1]?.[1]).toMatchObject({
        startupAgent: 'claude',
        launchPreferences: { model: 'sonnet', effort: 'low' }
      })

      const effortOnlyBot = makeTestBot({
        folderWorkspaceId: BOT_HOME_FOLDER_ID,
        agent: 'claude',
        workerLaunch: { options: { effort: 'high' } }
      })
      vi.spyOn(home.runtime.bots, 'list').mockReturnValue([effortOnlyBot])

      const localTerminal = await home.callStart(
        {
          spec: 'effort-only local terminal start',
          from: BOT_ADDRESS,
          worktree: 'id:repo::worktree',
          agent: 'claude'
        },
        homeCtx
      )
      expect(localTerminal).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'claude', model: null, effort: null },
          effective: { agent: 'claude', model: null, effort: 'high' }
        }
      })
      expect(vi.mocked(home.runtime.createTerminal).mock.calls[0]?.[1]).toMatchObject({
        startupAgent: 'claude',
        launchPreferences: { effort: 'high' }
      })

      vi.spyOn(home.runtime, 'showRepo').mockResolvedValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: setup resolution reads only repo hook metadata when present.
        { id: 'repo', path: '/tmp/repo' } as never
      )
      const createWorktree = vi
        .spyOn(home.runtime, 'createManagedWorktree')
        .mockImplementation(async (options) => {
          const terminal = { handle: 'term_worker_99', worktreeId: 'repo::new-wt', title: 'worker' }
          options.onStartupTerminalCreated?.(terminal)
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree creation reads only worktree identity and startupTerminal.
          return {
            worktree: { id: 'repo::new-wt', repoId: 'repo', displayName: 'new-wt' },
            startupTerminal: terminal
          } as never
        })
      vi.spyOn(home.runtime, 'listTerminals').mockResolvedValue({
        terminals: [],
        totalCount: 0,
        truncated: false
      })
      await home.callStart(
        {
          spec: 'effort-only new worktree terminal start',
          from: BOT_ADDRESS,
          worktree: 'new-top-level',
          repo: 'repo',
          name: 'new-wt',
          agent: 'claude'
        },
        homeCtx
      )
      expect(createWorktree.mock.calls[0]?.[0]).toMatchObject({
        startupAgent: 'claude',
        startupLaunchPreferences: { effort: 'high' }
      })

      const remoteFresh = await startRemoteOwnedWorker(
        home.runtime,
        WorkerStartParams.parse({
          spec: 'effort-only fresh remote-owned start',
          from: BOT_ADDRESS,
          on: 'owned-peer',
          worktree: 'id:remote-worktree',
          agent: 'claude'
        }),
        homeCtx,
        'req_bot_remote_effort_only'
      )
      expect(remoteFresh).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'claude', model: null, effort: null },
          effective: { agent: 'claude', model: null, effort: 'high' }
        }
      })
      expect(vi.mocked(peer.runtime.createTerminal).mock.calls[2]?.[1]).toMatchObject({
        startupAgent: 'claude',
        launchPreferences: { effort: 'high' }
      })

      await expect(
        home.callStart(
          {
            spec: 'non-peer cannot forge botWorkerLaunchOptions',
            from: BOT_ADDRESS,
            worktree: 'id:repo::worktree',
            agent: 'claude',
            botWorkerLaunchOptions: { effort: 'high' }
          },
          homeCtx
        )
      ).rejects.toMatchObject({ code: 'invalid_argument' })
    } finally {
      home.db.close()
      peer.db.close()
    }
  })

  it('never injects workerLaunch on --terminal reuse or remote retries and forwards sanitized options on fresh remote starts', () => {
    const bot = makeTestBot({
      folderWorkspaceId: BOT_HOME_FOLDER_ID,
      agent: 'codex',
      workerLaunch: { model: 'gpt-5.2-codex', options: { effort: 'high', serviceTier: 'fast' } }
    })
    const runtime = { bots: { list: () => [bot] } }
    const caller = botCaller()

    expect(
      withBotWorkerLaunchDefaults(runtime, caller, {
        from: BOT_ADDRESS,
        spec: 'reuse',
        terminal: 'term_1'
      })
    ).toEqual({
      from: BOT_ADDRESS,
      spec: 'reuse',
      terminal: 'term_1'
    })

    expect(
      withBotWorkerLaunchDefaults(runtime, caller, {
        from: BOT_ADDRESS,
        task: 'task_1',
        retryOf: 'ctx_remote_1',
        on: 'server',
        agent: 'codex'
      })
    ).toEqual({
      from: BOT_ADDRESS,
      task: 'task_1',
      retryOf: 'ctx_remote_1',
      on: 'server',
      agent: 'codex'
    })

    const defaulted = withBotWorkerLaunchDefaults(runtime, caller, {
      from: BOT_ADDRESS,
      spec: 'remote work',
      on: 'server',
      agent: 'codex'
    })
    expect(defaulted).toMatchObject({
      agent: 'codex',
      model: 'gpt-5.2-codex',
      effort: 'high',
      botWorkerLaunchOptions: { model: 'gpt-5.2-codex', effort: 'high', serviceTier: 'fast' }
    })
    const forwarded = serverStartOptions(defaulted)
    expect(forwarded).toMatchObject({
      spec: 'remote work',
      agent: 'codex',
      model: 'gpt-5.2-codex',
      effort: 'high',
      botWorkerLaunchOptions: { model: 'gpt-5.2-codex', effort: 'high', serviceTier: 'fast' }
    })
  })
})
