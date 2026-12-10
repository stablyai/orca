import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { OPENCODE_MODEL_TRANSPORT_REFUSAL } from '../../../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { Bot } from '../../../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../../shared/execution-host/execution-host'
import {
  ORCHESTRATION_BOT_WORKER_LAUNCH_FALLBACK_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { folderWorkspaceKey } from '../../../../../../../shared/workspace/identity/workspace-scope'
import {
  peerCoordinatorCaller,
  type OrchestrationSessionCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { startRemoteOwnedWorker } from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../core'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  isStartReceipt
} from '../release/worker-release.test-fixture'

const BOT_SESSION_ID = testOrcaSessionId('4b5c6d7e-8f9a-4b0c-9d1e-2f3a4b5c6d7e')
const BOT_ADDRESS = formatOrcaSessionAddress(BOT_SESSION_ID)
const BOT_FOLDER_WORKSPACE_ID = 'bot-fallback-ws'
const BOT_HOME_KEY = folderWorkspaceKey(BOT_FOLDER_WORKSPACE_ID)

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {}
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-fallback-1',
    name: 'Coordinator',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'coordinator',
    folderWorkspaceId: BOT_FOLDER_WORKSPACE_ID,
    agent: 'codex',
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

function makeBotCaller(): OrchestrationSessionCaller {
  return {
    address: BOT_ADDRESS,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: BOT_SESSION_ID,
    sessionId: BOT_SESSION_ID,
    workspaceId: BOT_HOME_KEY
  }
}

function createBotStartFixture(bots: readonly Bot[]) {
  const base = createWorkerReleaseFixture()
  const { db, runtime } = base
  const activeRunId = db.createRun({
    objective: 'Bot fallback launch test Run',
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

  return { db, runtime, activeRunId, callStart }
}

describe('bot workerLaunch OpenCode refusals and remote-owned retry fallback negotiation', () => {
  let activeDb: ReturnType<typeof createBotStartFixture>['db'] | null = null

  afterEach(() => {
    activeDb?.close()
    activeDb = null
    vi.restoreAllMocks()
  })

  it('drops bot OpenCode default model with a bot warning when OpenCode args refuse it while preserving explicit model refusals', async () => {
    const bot = makeBot({
      agent: 'opencode',
      workerLaunch: { model: 'anthropic/claude-sonnet-4-5' }
    })
    const { db, runtime, activeRunId, callStart } = createBotStartFixture([bot])
    activeDb = db

    vi.spyOn(runtime, 'resolveOrchestrationAgentLauncher').mockImplementation((selector) =>
      selector === 'opencode' ? 'opencode' : undefined
    )
    const refusal = new OrchestrationError(
      'capability_unsupported',
      OPENCODE_MODEL_TRANSPORT_REFUSAL
    )
    vi.spyOn(runtime, 'probeOrchestrationOpenCodeModelLaunchSupport').mockRejectedValue(refusal)

    // Local existing workspace: bot default drops with bot-specific warning and worker starts normally.
    const started = await callStart({
      run: activeRunId,
      from: BOT_ADDRESS,
      spec: 'opencode bot default with configured args',
      worktree: 'id:repo::worktree',
      agent: 'opencode'
    })
    expect(started).toMatchObject({
      state: 'ready',
      launch: {
        requested: { agent: 'opencode', model: null, effort: null },
        effective: { agent: 'opencode', model: null, effort: null }
      },
      warning: `not applying bot worker default model anthropic/claude-sonnet-4-5: ${OPENCODE_MODEL_TRANSPORT_REFUSAL}`
    })
    expect(vi.mocked(runtime.createTerminal).mock.calls[0]?.[1]).not.toHaveProperty(
      'launchPreferences'
    )

    // Explicit --model on the same workspace remains refused.
    await expect(
      callStart({
        run: activeRunId,
        from: BOT_ADDRESS,
        spec: 'opencode explicit model with configured args',
        worktree: 'id:repo::worktree',
        agent: 'opencode',
        model: 'anthropic/claude-sonnet-4-5'
      })
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: OPENCODE_MODEL_TRANSPORT_REFUSAL
    })
    expect(runtime.createTerminal).toHaveBeenCalledTimes(1)

    // Remote-owned fresh start: peer probe refusal drops bot default with bot warning and retries without model,
    // while an explicit --model stays refused.
    vi.spyOn(runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    vi.spyOn(runtime, 'readMachineName').mockReturnValue('home-mac')
    vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue({
      environmentId: 'env-oc-peer',
      name: 'oc-peer',
      peerFingerprint: 'fp-oc-peer',
      homePeerFingerprint: 'home-fp',
      pairingRevision: 1
    })
    const peerCalls: Record<string, unknown>[] = []
    vi.spyOn(runtime, 'callOrchestrationWorkerServer').mockImplementation(
      async (_envId, method, payload) => {
        if (method === 'status.get') {
          return {
            runtimeId: 'rt-oc-peer',
            capabilities: [
              ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
              ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
              ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
            ]
          }
        }
        const record = asRecord(payload)
        peerCalls.push(record)
        if (record.model) {
          throw refusal
        }
        return {
          dispatchId: 'ctx_remote_oc_1',
          run: { id: 'peer_run_oc' },
          state: 'ready',
          agent: 'opencode',
          launch: {
            requested: { agent: 'opencode', model: null, effort: null },
            effective: { agent: 'opencode', model: null, effort: null }
          }
        }
      }
    )

    const remoteStarted = await startRemoteOwnedWorker(
      runtime,
      WorkerStartParams.parse({
        run: activeRunId,
        from: BOT_ADDRESS,
        spec: 'remote opencode bot default',
        on: 'oc-peer',
        worktree: 'id:remote-wt',
        agent: 'opencode'
      }),
      { runtime, orchestrationCaller: makeBotCaller() },
      'req-remote-oc-bot'
    )
    expect(remoteStarted).toMatchObject({
      state: 'ready',
      warning: `not applying bot worker default model anthropic/claude-sonnet-4-5: ${OPENCODE_MODEL_TRANSPORT_REFUSAL}`
    })
    expect(peerCalls).toHaveLength(2)
    expect(peerCalls[0]?.model).toBe('anthropic/claude-sonnet-4-5')
    expect(peerCalls[1]?.model).toBeUndefined()

    await expect(
      startRemoteOwnedWorker(
        runtime,
        WorkerStartParams.parse({
          run: activeRunId,
          from: BOT_ADDRESS,
          spec: 'remote opencode explicit model',
          on: 'oc-peer',
          worktree: 'id:remote-wt',
          agent: 'opencode',
          model: 'anthropic/claude-sonnet-4-5'
        }),
        { runtime, orchestrationCaller: makeBotCaller() },
        'req-remote-oc-explicit'
      )
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: OPENCODE_MODEL_TRANSPORT_REFUSAL
    })
  })

  it('negotiates botWorkerLaunchFallback on remote-owned retries: warns and omits on older peers, applies on capable peers', async () => {
    const bareBot = makeBot({ agent: 'codex' })
    const bot = makeBot({
      agent: 'codex',
      workerLaunch: { model: 'gpt-5.2-codex', options: { effort: 'high' } }
    })
    const home = createBotStartFixture([bot])
    const peer = createBotStartFixture([])
    activeDb = home.db
    try {
      vi.spyOn(peer.runtime, 'showManagedTerminalWorkspace').mockResolvedValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only workspace id.
        { id: 'remote-wt' } as never
      )
      vi.spyOn(home.runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
      vi.spyOn(home.runtime, 'readMachineName').mockReturnValue('home-mac')

      const runRetryAgainstPeer = async (args: {
        envId: string
        serverName: string
        peerFingerprint: string
        runtimeId: string
        capabilities: readonly string[]
        priorRecorded?: { model: string; effort?: string }
        requestSuffix: string
      }) => {
        vi.spyOn(home.runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue({
          environmentId: args.envId,
          name: args.serverName,
          peerFingerprint: args.peerFingerprint,
          homePeerFingerprint: 'home-fp',
          pairingRevision: 1
        })
        const sentPayloads: Record<string, unknown>[] = []
        vi.spyOn(home.runtime, 'callOrchestrationWorkerServer').mockImplementation(
          async (_envId, method, payload, _timeoutMs, meta) => {
            if (method === 'status.get') {
              return { runtimeId: args.runtimeId, capabilities: [...args.capabilities] }
            }
            const record = asRecord(payload)
            sentPayloads.push(record)
            const caller = peerCoordinatorCaller(
              peer.db.admitPeerRun({
                peerFingerprint: 'home-fp',
                peerRun: meta!.orchestrationPeerRun!
              })
            )
            // Older peers strip unknown fields like botWorkerLaunchFallback during schema parsing.
            const peerPayload = args.capabilities.includes(
              ORCHESTRATION_BOT_WORKER_LAUNCH_FALLBACK_RUNTIME_CAPABILITY
            )
              ? record
              : (({ botWorkerLaunchFallback: _stripped, ...rest }) => rest)(record)
            return peer.callStart(
              { ...peerPayload, from: caller.address },
              { runtime: peer.runtime, orchestrationCaller: caller }
            )
          }
        )

        const task = home.db.createTask({
          spec: `remote retry ${args.requestSuffix}`,
          runId: home.activeRunId
        })
        // When testing a bare prior dispatch, start the initial attempt before workerLaunch is configured.
        vi.mocked(home.runtime.bots.list).mockReturnValue([args.priorRecorded ? bot : bareBot])
        const first = await startRemoteOwnedWorker(
          home.runtime,
          WorkerStartParams.parse({
            run: home.activeRunId,
            task: task.id,
            from: BOT_ADDRESS,
            on: args.serverName,
            worktree: 'id:remote-wt',
            agent: 'codex',
            ...(args.priorRecorded ? args.priorRecorded : {})
          }),
          { runtime: home.runtime, orchestrationCaller: makeBotCaller() },
          `req-first-${args.requestSuffix}`
        )
        vi.mocked(home.runtime.bots.list).mockReturnValue([bot])
        if (!isStartReceipt(first)) {
          throw new Error('expected first remote-owned receipt')
        }
        expect(
          peer.db.settleWorkerReport({
            taskId: task.id,
            dispatchId: first.dispatchId,
            outcome: 'failed',
            result: 'failed attempt'
          }).action
        ).toBe('settled')
        home.db.db.prepare("UPDATE tasks SET status = 'failed' WHERE id = ?").run(task.id)
        sentPayloads.length = 0

        const retry = await startRemoteOwnedWorker(
          home.runtime,
          WorkerStartParams.parse({
            run: home.activeRunId,
            task: task.id,
            from: BOT_ADDRESS,
            retryOf: first.dispatchId,
            on: args.serverName,
            worktree: 'id:remote-wt'
          }),
          { runtime: home.runtime, orchestrationCaller: makeBotCaller() },
          `req-retry-${args.requestSuffix}`
        )
        return { retry, retryPayload: sentPayloads[0] }
      }

      const olderCapabilities = [
        ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
        ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
        ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
      ]
      const capableCapabilities = [
        ...olderCapabilities,
        ORCHESTRATION_BOT_WORKER_LAUNCH_FALLBACK_RUNTIME_CAPABILITY
      ]

      // Older peer lacking botWorkerLaunchFallback: home omits the field, never sets top-level model/effort, and warns.
      const olderBare = await runRetryAgainstPeer({
        envId: 'env-older-owned',
        serverName: 'older-owned-peer',
        peerFingerprint: 'fp-older-owned',
        runtimeId: 'rt-older-owned',
        capabilities: olderCapabilities,
        requestSuffix: 'older-bare'
      })
      expect(olderBare.retryPayload).not.toHaveProperty('botWorkerLaunchFallback')
      expect(olderBare.retryPayload?.model).toBeUndefined()
      expect(olderBare.retryPayload?.effort).toBeUndefined()
      expect(olderBare.retry).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'codex', model: null, effort: null },
          effective: { agent: 'codex', model: null, effort: null }
        },
        warning:
          'not applying bot worker default model gpt-5.2-codex / effort high: Connected server older-owned-peer does not support bot worker launch fallbacks on retries.'
      })

      // Older peer with peer-recorded retry preferences preserves them instead of letting bot defaults override them.
      const olderPinned = await runRetryAgainstPeer({
        envId: 'env-older-owned',
        serverName: 'older-owned-peer',
        peerFingerprint: 'fp-older-owned',
        runtimeId: 'rt-older-owned',
        capabilities: olderCapabilities,
        priorRecorded: { model: 'gpt-5.1-codex', effort: 'low' },
        requestSuffix: 'older-pinned'
      })
      expect(olderPinned.retryPayload).not.toHaveProperty('botWorkerLaunchFallback')
      expect(olderPinned.retryPayload?.model).toBeUndefined()
      expect(olderPinned.retryPayload?.effort).toBeUndefined()
      expect(olderPinned.retry).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'codex', model: 'gpt-5.1-codex', effort: 'low' },
          effective: { agent: 'codex', model: 'gpt-5.1-codex', effort: 'low' }
        }
      })

      // Capable peer receives botWorkerLaunchFallback (still with top-level model/effort unset) and applies it when bare.
      const capableBare = await runRetryAgainstPeer({
        envId: 'env-capable-owned',
        serverName: 'capable-owned-peer',
        peerFingerprint: 'fp-capable-owned',
        runtimeId: 'rt-capable-owned',
        capabilities: capableCapabilities,
        requestSuffix: 'capable-bare'
      })
      expect(capableBare.retryPayload?.botWorkerLaunchFallback).toEqual({
        agent: 'codex',
        model: 'gpt-5.2-codex',
        effort: 'high'
      })
      expect(capableBare.retryPayload?.model).toBeUndefined()
      expect(capableBare.retryPayload?.effort).toBeUndefined()
      expect(capableBare.retry).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' },
          effective: { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' }
        }
      })
      expect(capableBare.retry).not.toHaveProperty('warning')

      const capablePinned = await runRetryAgainstPeer({
        envId: 'env-capable-owned',
        serverName: 'capable-owned-peer',
        peerFingerprint: 'fp-capable-owned',
        runtimeId: 'rt-capable-owned',
        capabilities: capableCapabilities,
        priorRecorded: { model: 'gpt-5.1-codex', effort: 'low' },
        requestSuffix: 'capable-pinned'
      })
      expect(capablePinned.retry).toMatchObject({
        state: 'ready',
        launch: {
          requested: { agent: 'codex', model: 'gpt-5.1-codex', effort: 'low' },
          effective: { agent: 'codex', model: 'gpt-5.1-codex', effort: 'low' }
        }
      })
      expect(capablePinned.retry).not.toHaveProperty('warning')
    } finally {
      peer.db.close()
    }
  })
})
