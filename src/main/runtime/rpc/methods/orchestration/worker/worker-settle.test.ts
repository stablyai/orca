import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { RpcDispatcher } from '../../../dispatcher'
import { eraseRpcMethods, isStreamingMethod, type RpcRequest } from '../../../core'
import {
  pairedOrchestrationPeers,
  type OrchestrationWorkerServer
} from '../../../../orchestration/federation/environment-transport'
import { openRemoteRunLink } from '../../../../orchestration/db/remote-owned/remote-run-links'
import {
  recordRemoteStart,
  reserveRemotePlacement
} from '../../../../orchestration/db/remote-owned/remote-placements'
import { routeRemoteOwnedCall } from '../../../../orchestration/federation/remote-owned/remote-owned-route'
import { getFollowUpDispatch } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { observeTerminalWorkerExit } from '../../../../orchestration/workers/lifecycle/worker-exit-observation'
import type { OrchestrationCompatibilityCallerAuthority } from '../../../../orchestration/terminal-authority/orchestration-compatibility-authority'
import type { PairedRuntimeConnection } from '../../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { COORDINATOR_PANE_KEY, createOrchestrationRpcHarness } from '../rpc-test-harness'

const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const OTHER_PANE = 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const WORKER_INCARNATION = 'pty-worker:11111111-1111-4111-8111-111111111111'
const COORD_EVIDENCE = {
  terminalHandle: 'term_coord',
  paneKey: COORDINATOR_PANE_KEY,
  launchToken: 'fixture-coord-token'
}
const OTHER_EVIDENCE = {
  terminalHandle: 'term_other',
  paneKey: OTHER_PANE,
  launchToken: 'fixture-other-token'
}

function compatibilityAuthority(
  terminalHandle: string,
  paneKey: string
): OrchestrationCompatibilityCallerAuthority {
  return {
    hostScope: { kind: 'local', hostId: 'local' },
    paneKey,
    terminalHandle,
    processIncarnation: 'pty-fixture:00000000-0000-4000-8000-000000000000',
    launchTokenHash: 'fixture-token-hash'
  }
}
const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

describe('orchestration.workerSettle dispatcher boundary', () => {
  const harness = createOrchestrationRpcHarness()
  let requestId = 0

  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  function setupWorker(hostScope?: string) {
    const state = harness.setup()
    vi.spyOn(state.runtime, 'getTerminalPaneKey').mockImplementation((handle) => {
      if (handle === 'term_coord') {
        return COORDINATOR_PANE_KEY
      }
      if (handle === 'term_worker') {
        return WORKER_PANE
      }
      if (handle === 'term_other') {
        return OTHER_PANE
      }
      return null
    })
    vi.spyOn(state.runtime, 'verifyOrchestrationCompatibilityCaller').mockImplementation(
      (evidence) => {
        if (evidence?.terminalHandle === 'term_coord') {
          return compatibilityAuthority('term_coord', COORDINATOR_PANE_KEY)
        }
        if (evidence?.terminalHandle === 'term_other') {
          return compatibilityAuthority('term_other', OTHER_PANE)
        }
        return null
      }
    )
    vi.spyOn(state.runtime, 'notifyMessageArrived').mockImplementation(() => {})
    vi.spyOn(state.runtime, 'getExactWorkerProviderSession').mockReturnValue(null)
    const dispatcher = new RpcDispatcher({ runtime: state.runtime, methods: ORCHESTRATION_METHODS })
    const task = state.db.createTask({ spec: 'review the diff' })
    const { dispatch } = state.db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: COORDINATOR_PANE_KEY },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    state.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: WORKER_PANE,
      processIncarnation: WORKER_INCARNATION,
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'external',
      hostScope
    })
    state.db.markWorkerDispatchReady(dispatch.id)
    const call = (
      method: string,
      params: Record<string, unknown>,
      evidence?: RpcRequest['orchestrationCompatibilityEvidence']
    ) => {
      requestId += 1
      return dispatcher.dispatch({
        id: `call_${requestId}`,
        authToken: 'local',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationRequestId: `request_${requestId}`,
        method,
        params,
        ...(evidence ? { orchestrationCompatibilityEvidence: evidence } : {})
      })
    }
    return { ...state, dispatcher, task, dispatch, call }
  }

  it('refuses a declared coordinator terminal when compatibility evidence attests another caller', async () => {
    const { db, runtime, task, dispatch, call } = setupWorker()
    vi.spyOn(runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue({
      hostScope: { kind: 'local', hostId: 'local' },
      paneKey: WORKER_PANE,
      terminalHandle: 'term_worker',
      processIncarnation: WORKER_INCARNATION,
      launchTokenHash: 'fixture-token-hash'
    })
    const response = await call(
      'orchestration.workerSettle',
      {
        dispatch: dispatch.id,
        outcome: 'succeeded',
        result: 'review passed',
        from: 'term_coord'
      },
      { terminalHandle: 'term_worker', paneKey: WORKER_PANE, launchToken: 'fixture-token' }
    )
    expect(response).toMatchObject({
      ok: false,
      error: {
        code: 'consumer_fenced',
        message: expect.stringContaining('attested as term_worker and cannot act as term_coord')
      }
    })
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    expect(db.getTask(task.id)?.status).toBe('dispatched')
    expect(db.getWorkerDispatch(dispatch.id)?.state).toBe('ready')
  })

  it('refuses a declared-only coordinator handle with no verified identity', async () => {
    const { db, task, dispatch, call } = setupWorker()
    await expect(
      call('orchestration.workerSettle', {
        dispatch: dispatch.id,
        outcome: 'succeeded',
        result: 'review passed',
        from: 'term_coord'
      })
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'consumer_fenced',
        message: expect.stringContaining('declared handle alone cannot prove it')
      }
    })
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    expect(db.getTask(task.id)?.status).toBe('dispatched')
    expect(db.getWorkerDispatch(dispatch.id)?.state).toBe('ready')
  })

  it('refuses settlement when compatibility evidence does not verify', async () => {
    const { db, runtime, task, dispatch, call } = setupWorker()
    vi.spyOn(runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue(null)
    await expect(
      call(
        'orchestration.workerSettle',
        {
          dispatch: dispatch.id,
          outcome: 'succeeded',
          result: 'review passed',
          from: 'term_coord'
        },
        COORD_EVIDENCE
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    expect(db.getTask(task.id)?.status).toBe('dispatched')
    expect(db.getWorkerDispatch(dispatch.id)?.state).toBe('ready')
  })

  it('refuses a non-supervising coordinator with consumer_fenced', async () => {
    const { db, dispatch, call } = setupWorker()
    await expect(
      call(
        'orchestration.workerSettle',
        {
          dispatch: dispatch.id,
          outcome: 'succeeded',
          result: 'review passed',
          from: 'term_other'
        },
        OTHER_EVIDENCE
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
  })

  it('settles idempotently, captures the resume session, rejects a conflict, and survives the one-shot close', async () => {
    const { db, runtime, task, dispatch, call } = setupWorker()
    vi.mocked(runtime.getExactWorkerProviderSession).mockReturnValue({
      paneKey: WORKER_PANE,
      processIncarnation: WORKER_INCARNATION,
      connectionId: null,
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'worker-session-1' },
      observedAt: 1_700_000_000_000
    })
    const params = {
      dispatch: dispatch.id,
      outcome: 'succeeded',
      result: 'review passed',
      from: 'term_coord'
    }
    await expect(call('orchestration.workerSettle', params, COORD_EVIDENCE)).resolves.toMatchObject(
      {
        ok: true,
        result: {
          dispatchId: dispatch.id,
          taskId: task.id,
          outcome: 'succeeded',
          state: 'succeeded',
          alreadySettled: false
        }
      }
    )
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('completed')
    expect(db.getTask(task.id)).toMatchObject({ status: 'completed', result: 'review passed' })
    expect(db.getWorkerDispatch(dispatch.id)).toMatchObject({
      state: 'succeeded',
      stage: 'settled'
    })
    expect(runtime.getExactWorkerProviderSession).toHaveBeenCalledWith(
      'term_worker',
      expect.any(Number)
    )
    expect(db.getWorkerTerminalResourceByOwner(dispatch.id)?.resume_session).toContain(
      'worker-session-1'
    )
    await expect(call('orchestration.workerSettle', params, COORD_EVIDENCE)).resolves.toMatchObject(
      {
        ok: true,
        result: { alreadySettled: true }
      }
    )
    await expect(
      call(
        'orchestration.workerSettle',
        {
          ...params,
          outcome: 'failed',
          result: 'changed mind'
        },
        COORD_EVIDENCE
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'dispatch_inactive' } })

    observeTerminalWorkerExit(
      db,
      'runtime-1',
      {
        handle: 'term_worker',
        paneKey: WORKER_PANE,
        processIncarnation: WORKER_INCARNATION,
        error: 'Terminal closed by operator request',
        options: { workerProcessExited: true, terminationReason: 'operator_close' },
        processExited: true,
        processDeathCertified: true,
        gone: { reason: 'lost', cause: 'it was closed in Orca', lastOutput: undefined }
      },
      { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    )
    await expect(
      call('orchestration.workerShow', { dispatch: dispatch.id })
    ).resolves.toMatchObject({
      ok: true,
      result: {
        dispatch: { status: 'completed' },
        worker: { state: 'succeeded', stage: 'settled' },
        terminalResource: { releaseState: 'released' }
      }
    })
  })

  it('reads the saved transcript reference back after the settled external terminal closes', async () => {
    const { db, runtime, dispatch, call } = setupWorker(
      JSON.stringify({ kind: 'local', hostId: 'local' })
    )
    const dir = mkdtempSync(join(tmpdir(), 'orca-worker-settle-'))
    const transcriptPath = join(dir, 'worker-session-1.jsonl')
    writeFileSync(
      transcriptPath,
      `${JSON.stringify({
        type: 'assistant',
        uuid: 'settled-1',
        timestamp: '2026-11-24T00:00:00.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'settled worker output' }]
        }
      })}\n`
    )
    try {
      vi.mocked(runtime.getExactWorkerProviderSession).mockReturnValue({
        paneKey: WORKER_PANE,
        processIncarnation: WORKER_INCARNATION,
        connectionId: null,
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'worker-session-1', transcriptPath },
        observedAt: 1_700_000_000_000
      })
      await expect(
        call(
          'orchestration.workerSettle',
          {
            dispatch: dispatch.id,
            outcome: 'succeeded',
            result: 'review passed',
            from: 'term_coord'
          },
          COORD_EVIDENCE
        )
      ).resolves.toMatchObject({ ok: true })

      observeTerminalWorkerExit(
        db,
        'runtime-1',
        {
          handle: 'term_worker',
          paneKey: WORKER_PANE,
          processIncarnation: WORKER_INCARNATION,
          error: 'Terminal closed by operator request',
          options: { workerProcessExited: true, terminationReason: 'operator_close' },
          processExited: true,
          processDeathCertified: true,
          gone: { reason: 'lost', cause: 'it was closed in Orca', lastOutput: undefined }
        },
        { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
      )

      expect(db.getWorkerTerminalResourceByOwner(dispatch.id)).toMatchObject({
        ownership_state: 'released',
        release_state: 'released'
      })
      const archive = db.getWorkerTerminalArchive(dispatch.id)
      expect(archive?.kind).toBe('transcript_pin')
      expect(JSON.parse(archive!.content)).toMatchObject({
        agent: 'claude',
        sessionId: 'worker-session-1',
        transcriptPath
      })
      const read = await call('orchestration.workerRead', { dispatch: dispatch.id })
      expect(read).toMatchObject({
        ok: true,
        result: { dispatchId: dispatch.id, source: 'transcript', archived: true }
      })
      expect(JSON.stringify(read)).toContain('settled worker output')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('starts no follow-through on the still-open terminal, so the planned close cannot fail a successor', async () => {
    const { db, runtime, dispatch, call, activeRunId } = setupWorker()
    const showWorkspace = vi
      .spyOn(runtime, 'showManagedTerminalWorkspace')
      .mockRejectedValue(new Error('workspace gone in fixture'))
    vi.mocked(runtime.getExactWorkerProviderSession).mockReturnValue({
      paneKey: WORKER_PANE,
      processIncarnation: WORKER_INCARNATION,
      connectionId: null,
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'worker-session-1' },
      observedAt: 1_700_000_000_000
    })
    db.insertMessage({
      from: 'term_coord',
      to: `dispatch:${dispatch.id}`,
      subject: 'One more check',
      body: 'Please check the second file too.',
      type: 'status',
      runId: activeRunId!
    })
    await expect(
      call(
        'orchestration.workerSettle',
        {
          dispatch: dispatch.id,
          outcome: 'succeeded',
          result: 'review passed',
          from: 'term_coord'
        },
        COORD_EVIDENCE
      )
    ).resolves.toMatchObject({ ok: true })
    // Background follow-through is fire-and-forget; flushing timers lets it reach placement if it ran.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    for (let flush = 0; flush < 5; flush += 1) {
      await vi.advanceTimersByTimeAsync(0)
    }
    vi.useRealTimers()
    expect(showWorkspace).not.toHaveBeenCalled()
    expect(getFollowUpDispatch(db, dispatch.id)).toBeUndefined()
    expect(db.getDispatchContextById(dispatch.id)?.follow_up_mail_at).toBeTruthy()
    expect(
      db
        .getAllMessagesForHandle(`run:${activeRunId}`)
        .some((message) => message.subject === 'Mail did not reach the finished worker')
    ).toBe(false)
    expect(db.getWorkerTerminalResourceByOwner(dispatch.id)?.resume_session).toContain(
      'worker-session-1'
    )

    observeTerminalWorkerExit(
      db,
      'runtime-1',
      {
        handle: 'term_worker',
        paneKey: WORKER_PANE,
        processIncarnation: WORKER_INCARNATION,
        error: 'Terminal closed by operator request',
        options: { workerProcessExited: true, terminationReason: 'operator_close' },
        processExited: true,
        processDeathCertified: true,
        gone: { reason: 'lost', cause: 'it was closed in Orca', lastOutput: undefined }
      },
      { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    )
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('completed')
    expect(db.getWorkerDispatch(dispatch.id)).toMatchObject({
      state: 'succeeded',
      stage: 'settled'
    })
    expect(db.getActiveDispatchForTerminal('term_worker', WORKER_PANE)).toBeUndefined()
    expect(getFollowUpDispatch(db, dispatch.id)).toBeUndefined()
  })

  it('refuses legacy federated attachments without settling the home projection', async () => {
    const { db, task, call, activeRunId } = setupWorker()
    const federatedTask = db.createTask({ spec: 'federated review', runId: activeRunId! })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: COORDINATOR_PANE_KEY },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: federatedTask.id,
      startOptions: { agent: 'codex' },
      federation: {
        environmentId: 'env_remote',
        environmentName: 'remote server',
        peerFingerprint: 'fp_remote',
        protocolVersion: 3
      }
    })
    db.reconcileFederatedWorkerStart({
      dispatchId: started.dispatch.id,
      state: 'ready',
      stage: 'remote_input_accepted',
      worktreeId: 'repo::remote',
      terminalHandle: 'term_remote'
    })
    await expect(
      call(
        'orchestration.workerSettle',
        {
          dispatch: started.dispatch.id,
          outcome: 'succeeded',
          result: 'remote review passed',
          from: 'term_coord'
        },
        COORD_EVIDENCE
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'unsupported_remote_dispatch' } })
    expect(db.getDispatchContextById(started.dispatch.id)?.status).toBe('dispatched')
    expect(db.getTask(federatedTask.id)?.status).toBe('dispatched')
    expect(db.getWorkerDispatch(started.dispatch.id)?.state).toBe('ready')
    expect(task.status).toBe('ready')
  })

  it('authorizes the originating Run before forwarding a remote-owned Dispatch to its server', async () => {
    const { db, runtime, ctx, activeRunId } = setupWorker()
    const link = openRemoteRunLink(db, activeRunId!, SERVER)
    const remoteTaskId = 'task_0123456789ab'
    const remoteDispatchId = 'ctx_remote000001'
    reserveRemotePlacement(db, {
      link,
      taskId: remoteTaskId,
      requestKey: 'remote-settle-fixture',
      create: { spec: 'remote review' },
      creator: { kind: 'system' }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: remoteTaskId,
      dispatchId: remoteDispatchId,
      requestKey: 'remote-settle-fixture',
      peerRunId: 'run_peer'
    })
    const callServer = vi.spyOn(runtime, 'callOrchestrationWorkerServer').mockResolvedValue({
      dispatchId: remoteDispatchId,
      taskId: remoteTaskId,
      outcome: 'succeeded',
      state: 'succeeded',
      alreadySettled: false
    })
    vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(SERVER)
    const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (candidate) => candidate.name === 'orchestration.workerSettle'
    )
    if (!method || isStreamingMethod(method)) {
      throw new Error('orchestration.workerSettle is registered')
    }
    const route = (from: string, evidence?: typeof COORD_EVIDENCE | typeof OTHER_EVIDENCE) => {
      const params = {
        dispatch: remoteDispatchId,
        outcome: 'succeeded',
        result: 'remote review passed',
        from
      }
      return routeRemoteOwnedCall(
        runtime,
        method,
        { id: 'remote_call', authToken: 'local', method: method.name, params },
        method.params ? method.params.parse(params) : params,
        { ...ctx, orchestrationCompatibilityEvidence: evidence }
      )
    }
    await expect(route('term_other', OTHER_EVIDENCE)).rejects.toMatchObject({
      code: 'consumer_fenced'
    })
    await expect(route('term_coord')).rejects.toMatchObject({ code: 'consumer_fenced' })
    expect(callServer).not.toHaveBeenCalled()
    await expect(route('term_coord', COORD_EVIDENCE)).resolves.toMatchObject({
      handled: true,
      result: { dispatchId: remoteDispatchId, outcome: 'succeeded' }
    })
    const forwarded = callServer.mock.calls[0]
    expect(forwarded?.[1]).toBe('orchestration.workerSettle')
    expect(forwarded?.[2]).toMatchObject({
      dispatch: remoteDispatchId,
      outcome: 'succeeded',
      result: 'remote review passed'
    })
    expect(forwarded?.[2]).not.toHaveProperty('from')
    expect(forwarded?.[4]).toMatchObject({
      orchestrationPeerRun: { runId: activeRunId }
    })
  })

  it('rechecks the originating supervisor at send time when a handover lands during server resolution', async () => {
    const { db, runtime, ctx, activeRunId } = setupWorker()
    const hostKey = Buffer.from('fixture-host-public-key').toString('base64')
    const deviceToken = 'fixture-device-token'
    const peers = pairedOrchestrationPeers(hostKey, deviceToken)
    const guardedServer: OrchestrationWorkerServer = {
      environmentId: 'env_server',
      name: 'server',
      peerFingerprint: peers.peerFingerprint,
      homePeerFingerprint: peers.homePeerFingerprint,
      pairingRevision: 1
    }
    const link = openRemoteRunLink(db, activeRunId!, guardedServer)
    const remoteTaskId = 'task_0123456789ab'
    const remoteDispatchId = 'ctx_remote000001'
    reserveRemotePlacement(db, {
      link,
      taskId: remoteTaskId,
      requestKey: 'remote-settle-guard-fixture',
      create: { spec: 'remote review' },
      creator: { kind: 'system' }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: remoteTaskId,
      dispatchId: remoteDispatchId,
      requestKey: 'remote-settle-guard-fixture',
      peerRunId: 'run_peer'
    })
    let releaseResolution!: () => void
    const resolutionGate = new Promise<void>((resolve) => {
      releaseResolution = resolve
    })
    let resolutions = 0
    vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockImplementation(async () => {
      resolutions += 1
      await resolutionGate
      return guardedServer
    })
    // The transport runs the send-time guard exactly as the socket path does: commit, then send.
    let delivered = false
    const connection: PairedRuntimeConnection = {
      endpoint: 'fixture-endpoint',
      hostPublicKeyB64: hostKey,
      credential: { kind: 'token', deviceToken }
    }
    const callServer = vi
      .spyOn(runtime, 'callOrchestrationWorkerServer')
      .mockImplementation(async (_env, _method, _params, _timeout, _envelope, send) => {
        const commit = await send?.prepareGuard?.(connection)
        if (commit?.() === false) {
          throw new Error('send-time guard refused the frame')
        }
        delivered = true
        return {
          dispatchId: remoteDispatchId,
          taskId: remoteTaskId,
          outcome: 'succeeded',
          state: 'succeeded',
          alreadySettled: false
        }
      })
    const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (candidate) => candidate.name === 'orchestration.workerSettle'
    )
    if (!method || isStreamingMethod(method)) {
      throw new Error('orchestration.workerSettle is registered')
    }
    const route = (from: string) => {
      const params = {
        dispatch: remoteDispatchId,
        outcome: 'succeeded',
        result: 'remote review passed',
        from
      }
      return routeRemoteOwnedCall(
        runtime,
        method,
        { id: 'remote_guard_call', authToken: 'local', method: method.name, params },
        method.params ? method.params.parse(params) : params,
        { ...ctx, orchestrationCompatibilityEvidence: COORD_EVIDENCE }
      )
    }

    const handedOver = route('term_coord')
    await vi.waitFor(() => expect(resolutions).toBeGreaterThan(0))
    db.bindRun({
      runId: activeRunId!,
      coordinatorHandle: 'term_other',
      coordinatorPaneKey: OTHER_PANE
    })
    releaseResolution()
    await expect(handedOver).rejects.toMatchObject({
      code: 'consumer_fenced',
      data: { effectsApplied: false }
    })
    expect(delivered).toBe(false)
    expect(callServer).toHaveBeenCalledTimes(1)
  })

  it('still sends a remote settlement through the guard when the supervisor is unchanged', async () => {
    const { db, runtime, ctx, activeRunId } = setupWorker()
    const hostKey = Buffer.from('fixture-host-public-key').toString('base64')
    const deviceToken = 'fixture-device-token'
    const peers = pairedOrchestrationPeers(hostKey, deviceToken)
    const guardedServer: OrchestrationWorkerServer = {
      environmentId: 'env_server',
      name: 'server',
      peerFingerprint: peers.peerFingerprint,
      homePeerFingerprint: peers.homePeerFingerprint,
      pairingRevision: 1
    }
    const link = openRemoteRunLink(db, activeRunId!, guardedServer)
    const remoteTaskId = 'task_0123456789ab'
    const remoteDispatchId = 'ctx_remote000002'
    reserveRemotePlacement(db, {
      link,
      taskId: remoteTaskId,
      requestKey: 'remote-settle-guard-ok-fixture',
      create: { spec: 'remote review' },
      creator: { kind: 'system' }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: remoteTaskId,
      dispatchId: remoteDispatchId,
      requestKey: 'remote-settle-guard-ok-fixture',
      peerRunId: 'run_peer'
    })
    vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(guardedServer)
    let delivered = false
    const connection: PairedRuntimeConnection = {
      endpoint: 'fixture-endpoint',
      hostPublicKeyB64: hostKey,
      credential: { kind: 'token', deviceToken }
    }
    vi.spyOn(runtime, 'callOrchestrationWorkerServer').mockImplementation(
      async (_env, _method, _params, _timeout, _envelope, send) => {
        const commit = await send?.prepareGuard?.(connection)
        if (commit?.() === false) {
          throw new Error('send-time guard refused the frame')
        }
        delivered = true
        return {
          dispatchId: remoteDispatchId,
          taskId: remoteTaskId,
          outcome: 'succeeded',
          state: 'succeeded',
          alreadySettled: false
        }
      }
    )
    const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (candidate) => candidate.name === 'orchestration.workerSettle'
    )
    if (!method || isStreamingMethod(method)) {
      throw new Error('orchestration.workerSettle is registered')
    }
    const params = {
      dispatch: remoteDispatchId,
      outcome: 'succeeded',
      result: 'remote review passed',
      from: 'term_coord'
    }
    await expect(
      routeRemoteOwnedCall(
        runtime,
        method,
        { id: 'remote_guard_ok_call', authToken: 'local', method: method.name, params },
        method.params ? method.params.parse(params) : params,
        { ...ctx, orchestrationCompatibilityEvidence: COORD_EVIDENCE }
      )
    ).resolves.toMatchObject({
      handled: true,
      result: { dispatchId: remoteDispatchId, outcome: 'succeeded' }
    })
    expect(delivered).toBe(true)
  })
})
