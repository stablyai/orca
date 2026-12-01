import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  workerIncarnation,
  workerPaneKey,
  type WorkerReleaseFixture
} from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { remoteServerPin } from '../../db/remote-owned/remote-run-links'
import { getOrchestrationPeerCapabilityCache } from '../orchestration-peer-capability-cache'
import type {
  OrchestrationEnvironmentTransport,
  OrchestrationWorkerServer
} from '../environment-transport'

// Hardcoded: the wire names a server advertises, as an older or newer peer sees them.
const SAME_SESSION = 'orchestration.retry-in-retained-session.v1'
const CONTRACT = 'orchestration.contract.v1'
const REMOTE_OWNED = 'orchestration.remote-owned-workers.v1'
const REPLACEMENT = 'pty-worker:22222222-2222-4222-8222-222222222222'
/** The agent Agent Sleep resumes in the pane in place of the one it stopped. */
const RESUMED = 'pty-worker:33333333-3333-4333-8333-333333333333'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

type Failure = { code: string }
type Attempt = { taskId: string; dispatchId: string; resourceId: string }

/** The paired server's state the home's transport reaches: which incarnation runs, and whether it
 *  is an older Orca, which drops the flag it does not know and does not advertise it. */
/** `restartBeforeSend`: the server restarts, as an Orca of that age, after its status was read for
 *  the next request and before that request reaches it. */
/** `loseNextReply`: the next request reaches the server, which runs it, but its reply is lost. */
type ServerHost = {
  runtimeId: string
  older: boolean
  missingContract?: boolean
  restartBeforeSend?: { older: boolean; missingContract?: boolean }
  loseNextReply?: boolean
}

/** What reached a pane's process: the paste, then Enter, each tagged with the process it reached. */
type Write = { to: string | null; data: 'paste' | 'enter' }

describe('worker-start --on --same-session through both Orcas’ RPC boundaries', () => {
  let home: WorkerReleaseFixture
  let server: WorkerReleaseFixture
  let host: ServerHost
  let homeRpc: RpcDispatcher
  let serverRpc: RpcDispatcher
  let calls = 0
  let writes: Write[] = []
  let duringBrief: {
    beforePaste?: () => void
    beforeEnter?: () => void
    /** The writer refuses after every check passed, before writing: a permission prompt, say. */
    refusePaste?: Error
  } = {}
  /** The process running in the server's worker pane now; every identity read derives from it. */
  let paneProcess: string

  beforeEach(() => {
    host = { runtimeId: 'rt_server_1', older: false }
    const transport: OrchestrationEnvironmentTransport = {
      resolve: () => SERVER,
      list: async () => [{ environmentId: SERVER.environmentId, name: SERVER.name }],
      hasEnvironment: () => true,
      call: async (_selector, method, params, _timeoutMs, envelope, _revision, send) => {
        calls += 1
        if (method === 'status.get') {
          const capabilities = host.missingContract
            ? []
            : [CONTRACT, REMOTE_OWNED, ...(host.older ? [] : [SAME_SESSION])]
          return {
            id: `status_${calls}`,
            ok: true,
            result: { runtimeId: host.runtimeId, capabilities },
            _meta: { runtimeId: host.runtimeId }
          } satisfies RuntimeRpcResponse<unknown>
        }
        if (host.restartBeforeSend && send?.expectedRuntimeId) {
          host.older = host.restartBeforeSend.older
          host.missingContract = host.restartBeforeSend.missingContract
          host.restartBeforeSend = undefined
          host.runtimeId = `${host.runtimeId}_restarted`
        }
        // As the real transport: a request pinned to another incarnation never leaves.
        if (send?.expectedRuntimeId && send.expectedRuntimeId !== host.runtimeId) {
          return {
            id: `changed_${calls}`,
            ok: false,
            error: { code: 'runtime_environment_changed', message: 'Runtime changed.' }
          } satisfies RuntimeRpcResponse<unknown>
        }
        const { reuseRetainedSession: _dropped, ...known } = Object(params)
        const loseReply = host.loseNextReply === true && method === 'orchestration.workerStart'
        if (loseReply) {
          host.loseNextReply = false
        }
        const answered: RuntimeRpcResponse<unknown> = await serverRpc.dispatch(
          {
            id: `from_home_${calls}`,
            authToken: 'home-token',
            method,
            params: host.older ? known : params,
            ...envelope,
            orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
          },
          {
            authenticatedCallerFingerprint: 'fp_home',
            pairedDeviceId: 'device_home',
            clientKind: 'runtime'
          }
        )
        if (loseReply) {
          throw new Error('The connection closed before the reply arrived.')
        }
        return answered
      }
    }
    home = createWorkerReleaseFixture({ orchestrationEnvironmentTransport: transport })
    // Installing the fixture's database arms the relay before the test can take over delivery.
    home.runtime.stopOrchestrationFederationRelay()
    server = createWorkerReleaseFixture()
    writes = []
    duringBrief = {}
    paneProcess = workerIncarnation
    vi.mocked(server.runtime.getTerminalProcessIncarnation).mockImplementation((handle) =>
      handle === 'term_worker' ? paneProcess : null
    )
    vi.mocked(server.runtime.getOrchestrationDispatchAuthority).mockImplementation((handle) =>
      handle === 'term_worker'
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the authority fields worker start reads.
          ({
            terminalHandle: handle,
            paneKey: workerPaneKey,
            processIncarnation: paneProcess,
            hostScope: { kind: 'local', hostId: 'local' }
          } as never)
        : null
    )
    // The native recipient the writer pins: one PTY id, whose process changes on replacement.
    vi.spyOn(server.runtime, 'getTerminalPromptRequestBinding').mockImplementation(() => ({
      ptyId: 'pty_worker',
      processIncarnation: paneProcess.split(':')[1]!,
      generation: 1
    }))
    vi.spyOn(server.runtime, 'readLaunchedAgentForeground').mockResolvedValue('agent')
    // The PTY writer's contract, as the runtime keeps it: `beforeWrite` runs before the paste and
    // again before Enter, then `assertBeforeWrite` with nothing awaited before the write it admits,
    // and `onWritten` after each write the host accepted.
    // The runtime's own recipient checks and held-prompt Enters are covered with the real writer in
    // held-prompt-resubmit-recipient.test.ts.
    vi.mocked(server.runtime.sendTerminalAgentPrompt).mockImplementation(
      async (handle, _prompt, options) => {
        duringBrief.beforePaste?.()
        await options.beforeWrite?.('pty_worker')
        options.assertBeforeWrite?.('pty_worker')
        if (duringBrief.refusePaste) {
          throw duringBrief.refusePaste
        }
        writes.push({ to: paneProcess, data: 'paste' })
        options.onWritten?.()
        duringBrief.beforeEnter?.()
        await options.beforeWrite?.('pty_worker')
        options.assertBeforeWrite?.('pty_worker')
        writes.push({ to: paneProcess, data: 'enter' })
        options.onWritten?.()
        return { handle, accepted: true, bytesWritten: 1 }
      }
    )
    vi.spyOn(home.runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    homeRpc = new RpcDispatcher({ runtime: home.runtime, methods: ORCHESTRATION_METHODS })
    serverRpc = new RpcDispatcher({ runtime: server.runtime, methods: ORCHESTRATION_METHODS })
  })

  afterEach(() => {
    home.runtime.stopOrchestrationFederationRelay()
    server.runtime.stopOrchestrationFederationRelay()
    vi.restoreAllMocks()
    home.db.close()
    server.db.close()
  })

  /** worker-start on the home, as its CLI sends it. */
  async function startOnHome(params: Record<string, unknown>, requestId: string) {
    const response = await homeRpc.dispatch(
      {
        id: requestId,
        authToken: 'local',
        method: 'orchestration.workerStart',
        params: { from: 'term_coord', on: 'server', worktree: 'id:repo::worktree', ...params },
        orchestrationRequestId: requestId,
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
      },
      {}
    )
    if (!response.ok) {
      throw Object.assign(new Error(response.error.message), { code: response.error.code })
    }
    return response.result
  }

  /** The Dispatch a start receipt names. */
  function dispatchIdOf(receipt: unknown): string {
    if (!isStartReceipt(receipt)) {
      throw new Error('expected a start receipt')
    }
    return receipt.dispatchId
  }

  /** Brings the server's settlement of an attempt home, as the relay does. */
  function relayHome(dispatchId: string): void {
    const conversationId = getRemoteDispatch(home.db, dispatchId)!.conversation_id
    for (const item of server.db.listPendingFederationRelay(conversationId, 'to_home')) {
      importRemoteOwnedItem(home.db, remoteServerPin(SERVER), {
        conversationId,
        sequence: item.sequence,
        messageId: item.message_id,
        kind: item.kind,
        payload: item.payload
      })
    }
  }

  /** A Task placed on the server whose attempt there failed, its session still held. */
  async function failedOnServer(): Promise<Attempt> {
    const started = await startOnHome({ spec: 'server work', agent: 'codex' }, 'req_first')
    if (!isStartReceipt(started) || !('taskId' in started) || typeof started.taskId !== 'string') {
      throw new Error('expected a start receipt from the server')
    }
    const failed = { taskId: started.taskId, dispatchId: started.dispatchId }
    server.db.settleWorkerReport({ ...failed, outcome: 'failed', result: 'worker failed' })
    relayHome(failed.dispatchId)
    const resource = server.db.getWorkerTerminalResourceByOwner(failed.dispatchId)!
    expect(resource).toMatchObject({ ownership_state: 'owned', release_state: 'not_requested' })
    writes = []
    return { ...failed, resourceId: resource.id }
  }

  function retry(failed: { taskId: string; dispatchId: string }, requestId: string) {
    return startOnHome(
      { task: failed.taskId, retryOf: failed.dispatchId, reuseRetainedSession: true },
      requestId
    )
  }

  /** The server's newest attempt for the Task, after a retry that answered. */
  function latestOnServer(taskId: string) {
    return server.db.getDispatchContext(taskId)!
  }

  /** What a refused retry must leave: no attempt after the failed one, its session untouched. */
  function expectNothingStarted(failed: Attempt) {
    expect(latestOnServer(failed.taskId).id).toBe(failed.dispatchId)
    expect(server.db.getWorkerTerminalResource(failed.resourceId)).toMatchObject({
      owner_dispatch_id: failed.dispatchId,
      ownership_state: 'owned'
    })
    expect(home.db.getTask(failed.taskId)?.status).toBe('failed')
    expect(writes).toEqual([])
  }

  /** The process in the worker's pane exits and another one starts in it. */
  function replaceProcess(): void {
    paneProcess = REPLACEMENT
  }

  /** Runs `change` while the start wakes the reused agent (here none is asleep), before its bind. */
  function beforeBind(change: () => void): void {
    vi.spyOn(server.runtime, 'wakeSleptAgentProcess').mockImplementationOnce(() => {
      change()
      return null
    })
  }

  const BRIEF_TO_SESSION: Write[] = [
    { to: workerIncarnation, data: 'paste' },
    { to: workerIncarnation, data: 'enter' }
  ]

  it('starts the retry in the same session, and a repeated request starts nothing more', async () => {
    const failed = await failedOnServer()
    const retried = await retry(failed, 'req_same')
    relayHome(dispatchIdOf(retried))
    const again = await retry(failed, 'req_same')

    expect(retried).toMatchObject({ state: 'ready', taskId: failed.taskId })
    expect(again).toMatchObject({ dispatchId: dispatchIdOf(retried) })
    const latest = latestOnServer(failed.taskId)
    expect(latest.retry_of_dispatch_id).toBe(failed.dispatchId)
    expect(latest.assignee_handle).toBe('term_worker')
    // The failed attempt's own session row, moved to the retry, not a fresh agent's new row.
    expect(server.db.getWorkerTerminalResourceByOwner(latest.id)).toMatchObject({
      id: failed.resourceId,
      process_incarnation: workerIncarnation,
      ownership_state: 'owned'
    })
    expect(writes).toEqual(BRIEF_TO_SESSION)
    expect(home.db.getTask(failed.taskId)?.status).toBe('dispatched')

    server.db.settleWorkerReport({
      taskId: failed.taskId,
      dispatchId: latest.id,
      outcome: 'failed',
      result: 'retry failed'
    })
    relayHome(latest.id)
    expect(home.db.getTask(failed.taskId)).toMatchObject({
      status: 'failed',
      result: 'retry failed'
    })
  })

  it('takes a session the person kept open, and keeps it kept open', async () => {
    const failed = await failedOnServer()
    server.db.retainWorkerTerminalResource(failed.dispatchId)

    await expect(retry(failed, 'req_kept')).resolves.toMatchObject({ state: 'ready' })
    expect(
      server.db.getWorkerTerminalResourceByOwner(latestOnServer(failed.taskId).id)
    ).toMatchObject({
      id: failed.resourceId,
      release_state: 'retained',
      retained_reason: 'user_requested'
    })
  })

  it('ignores the prior blocked Task snapshot when a retry is already running', async () => {
    const started = await startOnHome({ spec: 'server work', agent: 'codex' }, 'req_first')
    const dispatchId = dispatchIdOf(started)
    const taskId = server.db.getDispatchContextById(dispatchId)!.task_id
    server.db.abandonWorkerDispatch(dispatchId, 'epoch')
    relayHome(dispatchId)
    expect(home.db.getTask(taskId)?.status).toBe('blocked')

    const retried = await retry({ taskId, dispatchId }, 'req_blocked')
    const retryId = dispatchIdOf(retried)
    relayHome(retryId)

    expect(home.db.getTask(taskId)?.status).toBe('dispatched')
    expect(getRemoteDispatch(home.db, retryId)).toMatchObject({ worker_state: 'ready' })
  })

  it('refuses a session retained because its identity could not be proven', async () => {
    const failed = await failedOnServer()
    server.db.db
      .prepare(
        "UPDATE worker_terminal_resources SET release_state = 'retained', retained_reason = 'identity_unproven' WHERE id = ?"
      )
      .run(failed.resourceId)

    await expect(retry(failed, 'req_unproven')).rejects.toMatchObject<Failure>({
      code: 'worker_identity_changed'
    })
    expectNothingStarted(failed)
  })

  it('refuses a session whose pane another Run was given since', async () => {
    const failed = await failedOnServer()
    replaceProcess()
    // A coordinator on the server, in its own Run, starts a worker in the same pane's new process.
    const foreignTask = server.db.createTask({ spec: 'foreign', runId: server.activeRunId })
    const foreign = await server.call('orchestration.workerStart', {
      task: foreignTask.id,
      from: 'term_coord',
      terminal: 'term_worker'
    })
    expect(foreign).toMatchObject({ state: 'ready' })
    const foreignId = dispatchIdOf(foreign)
    const foreignResource = server.db.getWorkerTerminalResourceByOwner(foreignId)
    writes = []

    await expect(retry(failed, 'req_foreign')).rejects.toMatchObject<Failure>({
      code: 'forbidden'
    })
    expectNothingStarted(failed)
    expect(server.db.getWorkerTerminalResourceByOwner(foreignId)).toEqual(foreignResource)
  })

  it('refuses a session whose process was replaced, before any attempt exists', async () => {
    const failed = await failedOnServer()
    replaceProcess()

    await expect(retry(failed, 'req_replaced')).rejects.toMatchObject<Failure>({
      code: 'worker_identity_changed'
    })
    expectNothingStarted(failed)
  })

  it.each(['replaced', 'released'])(
    'starts nothing in a session %s while the retry is admitted',
    async (change) => {
      const failed = await failedOnServer()
      // The admission's last await before the claim asks whether the pane still runs an agent.
      vi.mocked(server.runtime.isTerminalRunningAgent).mockImplementationOnce(async () => {
        if (change === 'released') {
          server.db.requestWorkerTerminalRelease(failed.dispatchId)
        } else {
          replaceProcess()
        }
        return true
      })

      await expect(retry(failed, `req_admit_${change}`)).rejects.toMatchObject<Failure>({
        code: change === 'released' ? 'terminal_busy' : 'worker_identity_changed'
      })
      expect(latestOnServer(failed.taskId).id).toBe(failed.dispatchId)
      expect(writes).toEqual([])
    }
  )

  it('hands nothing to a process that replaced the session before the bind', async () => {
    const failed = await failedOnServer()
    beforeBind(replaceProcess)

    const retried = await retry(failed, 'req_bind_replaced')

    expect(retried).toMatchObject({ state: 'failed' })
    const latest = latestOnServer(failed.taskId)
    // The failed retry holds the row it reserved, under the process it pinned, never the
    // replacement; nothing was written anywhere.
    expect(latest.process_incarnation).toBe(workerIncarnation)
    expect(server.db.getWorkerTerminalResource(failed.resourceId)?.owner_dispatch_id).toBe(
      latest.id
    )
    expect(writes).toEqual([])
    // The session is gone, so a further in-place retry is refused rather than started fresh.
    relayHome(latest.id)
    await expect(
      retry({ taskId: failed.taskId, dispatchId: latest.id }, 'req_after_replaced')
    ).rejects.toMatchObject<Failure>({ code: 'worker_identity_changed' })
    expect(latestOnServer(failed.taskId).id).toBe(latest.id)
  })

  it('keeps the session when the retried attempt is released while the retry starts', async () => {
    const failed = await failedOnServer()
    // The release finds nothing to close: the claim already moved the row to the retry.
    let release: unknown
    beforeBind(() => {
      release = server.db.requestWorkerTerminalRelease(failed.dispatchId)
    })

    await expect(retry(failed, 'req_bind_released')).resolves.toMatchObject({ state: 'ready' })
    expect(release).toMatchObject({ disposition: 'retained', reason: 'ownership_transferred' })
    expect(server.db.getWorkerTerminalResource(failed.resourceId)).toMatchObject({
      owner_dispatch_id: latestOnServer(failed.taskId).id,
      release_state: 'not_requested'
    })
    expect(writes).toEqual(BRIEF_TO_SESSION)
  })

  it('writes nothing once the retry is stopped while it starts', async () => {
    const failed = await failedOnServer()
    beforeBind(() => {
      const starting = latestOnServer(failed.taskId).id
      server.db.beginWorkerStop(starting, 'epoch')
      server.db.settleWorkerStop(starting)
    })

    const retried = await retry(failed, 'req_stopped')

    expect(retried).not.toMatchObject({ state: 'ready' })
    expect(latestOnServer(failed.taskId).status).not.toBe('dispatched')
    expect(writes).toEqual([])
  })

  it('retries in place again after a retry that failed before its bind', async () => {
    const failed = await failedOnServer()
    beforeBind(() => {
      throw new Error('wake failed')
    })
    const first = await retry(failed, 'req_prebind_failed')
    expect(first).toMatchObject({ state: 'failed' })
    const attempt = latestOnServer(failed.taskId).id
    relayHome(attempt)

    const second = await retry({ taskId: failed.taskId, dispatchId: attempt }, 'req_again')

    expect(second).toMatchObject({ state: 'ready' })
    expect(server.db.getWorkerTerminalResourceByOwner(latestOnServer(failed.taskId).id)?.id).toBe(
      failed.resourceId
    )
    expect(writes).toEqual(BRIEF_TO_SESSION)
  })

  it('sends no part of the brief to a process that replaced the session after the bind', async () => {
    const failed = await failedOnServer()
    duringBrief.beforePaste = replaceProcess

    const retried = await retry(failed, 'req_write_replaced')

    expect(retried).toMatchObject({ state: 'failed' })
    expect(writes).toEqual([])
  })

  it('stops the brief at the replacement, and says part of it was written', async () => {
    const failed = await failedOnServer()
    duringBrief.beforeEnter = replaceProcess

    const retried = await retry(failed, 'req_enter_replaced')

    // The paste reached the bound session; Enter never reached its replacement.
    expect(writes).toEqual([{ to: workerIncarnation, data: 'paste' }])
    expect(retried).toMatchObject({ state: 'outcome_unknown' })
    relayHome(dispatchIdOf(retried))
    expect(home.db.getTask(failed.taskId)?.status).toBe('blocked')
  })

  it('fails cleanly when the writer refuses the brief before writing any of it', async () => {
    const failed = await failedOnServer()
    duringBrief.refusePaste = new Error('agent_prompt_blocked')

    const retried = await retry(failed, 'req_paste_refused')

    // Nothing reached the session, so the start did not end with an unknown outcome.
    expect(retried).toMatchObject({ state: 'failed' })
    expect(writes).toEqual([])
  })

  /** The session's agent was put to sleep; the start's wake resumes it in the pane as `RESUMED`,
   *  or, for `foreign`, a process the wake did not launch connects there instead. The real wake,
   *  with its launch-token proof, is covered against a real slept pane in slept-agent-wake.test.ts;
   *  this pane's identity is the fixture's, so its outcome is supplied here. */
  function asleepThenResumed(woken: 'resumed' | 'foreign' = 'resumed'): void {
    let asleep = true
    vi.spyOn(server.runtime, 'sleptAgentProcessIncarnation').mockImplementation((handle) =>
      asleep && handle === 'term_worker' ? paneProcess : null
    )
    vi.spyOn(server.runtime, 'wakeSleptAgentProcess').mockImplementationOnce(async () => {
      asleep = false
      paneProcess = woken === 'resumed' ? RESUMED : REPLACEMENT
      return woken === 'resumed' ? RESUMED : null
    })
  }

  it('hands nothing to a process the wake did not launch, and keeps the session row', async () => {
    const failed = await failedOnServer()
    asleepThenResumed('foreign')

    await expect(retry(failed, 'req_foreign_wake')).resolves.toMatchObject({
      state: 'failed',
      lastError: expect.stringContaining('was not resumed by this start')
    })
    const latest = latestOnServer(failed.taskId)
    expect(server.db.getWorkerTerminalResource(failed.resourceId)).toMatchObject({
      owner_dispatch_id: latest.id,
      process_incarnation: workerIncarnation
    })
    expect(latest.process_incarnation).not.toBe(REPLACEMENT)
    expect(writes).toEqual([])
  })

  it('writes the brief to the agent Agent Sleep resumed in the session', async () => {
    const failed = await failedOnServer()
    asleepThenResumed()

    await expect(retry(failed, 'req_slept')).resolves.toMatchObject({ state: 'ready' })
    expect(server.db.getWorkerTerminalResource(failed.resourceId)).toMatchObject({
      owner_dispatch_id: latestOnServer(failed.taskId).id,
      process_incarnation: RESUMED
    })
    expect(writes).toEqual([
      { to: RESUMED, data: 'paste' },
      { to: RESUMED, data: 'enter' }
    ])
  })

  it('adopts no process that replaced the resumed agent before the bind', async () => {
    const failed = await failedOnServer()
    asleepThenResumed()
    // The readiness wait after the wake is the start's last await before its bind.
    vi.mocked(server.runtime.waitForTerminal).mockImplementation(async (handle) => {
      if (paneProcess === RESUMED) {
        replaceProcess()
      }
      return { handle, condition: 'tui-idle', satisfied: true, status: 'running', exitCode: null }
    })

    await expect(retry(failed, 'req_resume_replaced')).resolves.toMatchObject({
      state: 'failed',
      lastError: expect.stringContaining('no longer runs the agent Agent Sleep resumed')
    })
    const latest = latestOnServer(failed.taskId)
    expect(latest.process_incarnation).not.toBe(REPLACEMENT)
    // The retry still holds the row it reserved, under the stopped process, never the replacement.
    expect(server.db.getWorkerTerminalResource(failed.resourceId)).toMatchObject({
      owner_dispatch_id: latest.id,
      process_incarnation: workerIncarnation
    })
    expect(writes).toEqual([])
  })

  it('sends nothing to a process that replaced the resumed agent after the bind', async () => {
    const failed = await failedOnServer()
    asleepThenResumed()
    duringBrief.beforePaste = replaceProcess

    await expect(retry(failed, 'req_slept_replaced')).resolves.toMatchObject({ state: 'failed' })
    expect(writes).toEqual([])
  })

  it('is refused by an older server, with nothing started there', async () => {
    host.older = true
    const failed = await failedOnServer()

    await expect(retry(failed, 'req_older')).rejects.toMatchObject<Failure>({
      code: 'invalid_argument'
    })
    expectNothingStarted(failed)
  })

  it('is refused when the server restarted onto an older Orca after it was seen to support it', async () => {
    const failed = await failedOnServer()
    // The first start's checks saw this incarnation support the flag; it then restarts older.
    host.runtimeId = 'rt_server_2'
    host.older = true

    await expect(retry(failed, 'req_downgraded')).rejects.toMatchObject<Failure>({
      code: 'incompatible_runtime'
    })
    expectNothingStarted(failed)
  })

  it('sends nothing to an older Orca the server restarted as after its status was read', async () => {
    const failed = await failedOnServer()
    host.restartBeforeSend = { older: true }

    await expect(retry(failed, 'req_restart_older')).rejects.toMatchObject<Failure>({
      code: 'incompatible_runtime'
    })
    expectNothingStarted(failed)
  })

  it('reads a server that restarted mid-send afresh, and retries in place when it still can', async () => {
    const failed = await failedOnServer()
    host.restartBeforeSend = { older: false }

    await expect(retry(failed, 'req_restart_same')).resolves.toMatchObject({ state: 'ready' })
    expect(server.db.getWorkerTerminalResourceByOwner(latestOnServer(failed.taskId).id)?.id).toBe(
      failed.resourceId
    )
    expect(writes).toEqual(BRIEF_TO_SESSION)
  })

  it("refuses --worktree current, which names the home's workspace, not the session's", async () => {
    const failed = await failedOnServer()

    await expect(
      startOnHome(
        {
          task: failed.taskId,
          retryOf: failed.dispatchId,
          reuseRetainedSession: true,
          worktree: 'current'
        },
        'req_current'
      )
    ).rejects.toMatchObject<Failure>({ code: 'invalid_argument' })
    expectNothingStarted(failed)
  })

  it.each([
    { missingCapability: 'same-session retry', missingContract: false },
    { missingCapability: 'the orchestration contract', missingContract: true }
  ])(
    'keeps the Task placed after a lost reply when the server restarts without $missingCapability',
    async ({ missingContract }) => {
      const failed = await failedOnServer()
      host.loseNextReply = true
      // The server starts the retry, but this computer never hears back.
      await expect(retry(failed, 'req_lost')).rejects.toBeDefined()
      const started = latestOnServer(failed.taskId)
      expect(started.id).not.toBe(failed.dispatchId)

      // The same request again, once the server restarted onto an older Orca: not sent this time.
      host.restartBeforeSend = { older: true, missingContract }
      await expect(retry(failed, 'req_lost')).rejects.toMatchObject<Failure>({
        code: 'operation_unknown'
      })
      // The started attempt keeps its placement here, so no second start runs for the Task.
      expect(
        home.db.db
          .prepare('SELECT task_id FROM remote_placements WHERE task_id = ?')
          .get(failed.taskId)
      ).toEqual({ task_id: failed.taskId })
      expect(home.db.getTask(failed.taskId)?.status).toBe('dispatched')
      expect(latestOnServer(failed.taskId).id).toBe(started.id)
    }
  )

  it('is refused for a start this computer runs for its own coordinator', async () => {
    const failed = await server.startSettledWorker('failed')

    await expect(
      server.call('orchestration.workerStart', {
        task: failed.taskId,
        from: 'term_coord',
        retryOf: failed.dispatchId,
        reuseRetainedSession: true
      })
    ).rejects.toMatchObject<Failure>({ code: 'invalid_argument' })
    expect(latestOnServer(failed.taskId).id).toBe(failed.dispatchId)
  })

  it.each([
    { missingCapability: 'same-session retry', missingContract: false },
    { missingCapability: 'the orchestration contract', missingContract: true }
  ])(
    'recovers a lost retry receipt after learning the restarted server lacks $missingCapability',
    async ({ missingContract }) => {
      const failed = await failedOnServer()
      host.loseNextReply = true
      await expect(retry(failed, 'req_lost')).rejects.toMatchObject({ code: 'runtime_error' })
      const started = latestOnServer(failed.taskId)
      host.older = true
      host.missingContract = missingContract
      host.runtimeId = 'rt_server_2'
      getOrchestrationPeerCapabilityCache(home.runtime).observeEpoch('fp_server', 'rt_server_2')

      await expect(retry(failed, 'req_lost')).resolves.toMatchObject({
        state: 'ready',
        taskId: failed.taskId,
        dispatchId: started.id
      })
      expect(getRemoteDispatch(home.db, started.id)).toMatchObject({ task_id: failed.taskId })
      expect(home.db.getTask(failed.taskId)?.status).toBe('dispatched')
      expect(latestOnServer(failed.taskId).id).toBe(started.id)
      expect(writes).toEqual(BRIEF_TO_SESSION)
    }
  )
})
