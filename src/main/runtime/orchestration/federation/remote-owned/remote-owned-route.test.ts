import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { peerCoordinatorAddress } from '../../addressing/orchestration-caller-identity'
import { OrchestrationDb } from '../../db/orchestration-db'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { openRemoteRunLink, remoteServerPin } from '../../db/remote-owned/remote-run-links'
import { formatMessageBanner } from '../../mailbox/formatting/message-formatting'
import { OrchestrationError } from '../../orchestration-error'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { eraseRpcMethods, type RpcContext, type RpcResponse } from '../../../rpc/core'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import {
  ORCHESTRATION_WORKER_START_METHODS,
  startWorker
} from '../../../rpc/methods/orchestration/worker/worker-start-method'
import {
  createSessionCallerHarness,
  orchestrationRequest,
  resultOf,
  SESSION_Y,
  WORKSPACE_X
} from '../../../rpc/orchestration/callers/session.test-fixture'
import { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { routeRemoteOwnedCall } from './remote-owned-route'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

const PEER_SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_peer',
  name: 'Peer',
  peerFingerprint: 'fp_peer',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

describe('worker-start --item --on', () => {
  let db: OrchestrationDb
  const resolveServer = vi.fn()
  const callServer = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this path reads only the stubbed members.
  const runtime = {
    getOrchestrationDb: () => db,
    resolveOrchestrationWorkerServer: resolveServer,
    callOrchestrationWorkerServer: callServer
  } as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local CLI caller; the route and the refusal read only runtime and caller.
  const ctx = { runtime } as unknown as RpcContext
  const params = { from: 'term_bot', spec: 'work', on: 'Windows', origin: 'bot-item:1' }

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    resolveServer.mockReset()
    callServer.mockReset()
  })
  afterEach(() => db.close())

  it('stays local without asking the paired server', async () => {
    const routed = await routeRemoteOwnedCall(
      runtime,
      eraseRpcMethods(ORCHESTRATION_WORKER_START_METHODS)[0]!,
      { id: 'r1', authToken: '', method: 'orchestration.workerStart', params },
      params,
      ctx
    )

    expect(routed).toEqual({ handled: false })
    expect(resolveServer).not.toHaveBeenCalled()
    expect(callServer).not.toHaveBeenCalled()
  })

  it('is refused by the ordinary start', async () => {
    await expect(startWorker(WorkerStartParams.parse(params), ctx)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining("--item can't be combined with --on")
    })
  })
})

describe("reply to an active paired worker's handoff", () => {
  it('routes orchestration.reply to the paired server and delivers one reply in the handoff thread', async () => {
    const peer = createSessionCallerHarness(hostRef)
    const peerHost = hostRef.current
    const runOnPeer = async <T>(fn: () => Promise<T>): Promise<T> => {
      hostRef.current = peerHost
      try {
        return await fn()
      } finally {
        hostRef.current = null
        structuredWorkerIdentities.clear()
      }
    }
    hostRef.current = null
    const homeDb = new OrchestrationDb(':memory:')
    const homeRuntime = new OrcaRuntimeService()
    vi.spyOn(homeRuntime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    vi.spyOn(homeRuntime, 'resolveOrchestrationWorkerServer').mockResolvedValue(PEER_SERVER)
    vi.spyOn(homeRuntime, 'callOrchestrationWorkerServer').mockImplementation(
      (_selector, method, params, _timeoutMs, envelope) =>
        runOnPeer(async () => {
          const replies: RpcResponse[] = []
          await peer.dispatcher.dispatchStreamingObjects(
            {
              id: 'peer_rpc_1',
              authToken: 'paired',
              method,
              params,
              orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
              ...envelope
            },
            (response) => replies.push(response),
            {
              clientKind: 'runtime',
              pairedDeviceId: 'dev_home',
              authenticatedCallerFingerprint: 'fp_home'
            }
          )
          const [response] = replies
          if (!response || !response.ok) {
            throw new OrchestrationError(
              response?.error.code ?? 'runtime_error',
              response?.error.message ?? 'Peer RPC failed',
              response?.error.data
            )
          }
          return response.result
        })
    )
    vi.spyOn(homeRuntime, 'readMachineName').mockReturnValue('Home')
    vi.spyOn(peer.runtime, 'notifyMessageArrived').mockImplementation(() => {})
    homeRuntime.setOrchestrationDb(homeDb)
    const homeDispatcher = new RpcDispatcher({
      runtime: homeRuntime,
      methods: ORCHESTRATION_METHODS
    })

    try {
      const homeRun = homeDb.createRun({
        objective: 'Send a handoff and stay active',
        coordinatorHandle: null,
        coordinatorPaneKey: null
      })
      const link = openRemoteRunLink(homeDb, homeRun.id, PEER_SERVER)
      reserveRemotePlacement(homeDb, {
        link,
        taskId: 'task_pairedhandoff',
        requestKey: 'fwd:start',
        create: { spec: 'Send a handoff and stay active' },
        creator: { kind: 'system' }
      })
      const peerRun = peer.db.admitPeerRun({
        peerFingerprint: 'fp_home',
        peerRun: {
          runId: homeRun.id,
          conversationId: link.conversation_id,
          label: 'Home'
        }
      })
      const coordinator = peerCoordinatorAddress(link.conversation_id)
      const workerHandle = mintStructuredWorkerHandle()
      const { dispatch } = peer.db.createStartingWorkerDispatch({
        adoptTaskId: 'task_pairedhandoff',
        taskSpec: 'Send a handoff and stay active',
        taskRunId: peerRun.run_id,
        creator: { kind: 'terminal', handle: coordinator, paneKey: coordinator },
        maxDepth: 3,
        startOptions: { agent: 'codex' },
        runtimeEpoch: peer.runtime.getRuntimeId()
      })
      peer.db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle: workerHandle,
        paneKey: mintStructuredWorkerPaneKey(SESSION_Y),
        processIncarnation: structuredWorkerProcessIncarnation(SESSION_Y),
        hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
        worktreeId: WORKSPACE_X,
        setupState: 'not_applicable',
        effects: [],
        terminalOwnership: 'created'
      })
      peer.db.markWorkerDispatchReady(dispatch.id)
      recordRemoteStart(homeDb, {
        conversationId: link.conversation_id,
        taskId: 'task_pairedhandoff',
        dispatchId: dispatch.id,
        requestKey: 'fwd:start',
        peerRunId: peerRun.run_id,
        agent: 'codex',
        worktreeId: WORKSPACE_X
      })

      const sent = resultOf(
        await runOnPeer(() =>
          peer.dispatch(
            orchestrationRequest(
              'orchestration.send',
              { type: 'handoff', subject: 'Test', body: 'Ready' },
              { sessionId: SESSION_Y }
            )
          )
        )
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.send receipt includes message.id.
      const handoffId = (sent.message as { id: string }).id
      for (const item of peer.db.listPendingFederationRelay(link.conversation_id, 'to_home')) {
        importRemoteOwnedItem(homeDb, remoteServerPin(PEER_SERVER), {
          conversationId: link.conversation_id,
          sequence: item.sequence,
          messageId: item.message_id,
          kind: item.kind,
          payload: item.payload
        })
      }

      const importedHandoff = homeDb.getMessageById(handoffId)!
      expect(formatMessageBanner(importedHandoff, { peerMail: homeDb })).toContain(
        `orca orchestration reply --id ${handoffId}`
      )

      const replyFromHome = () =>
        homeDispatcher.dispatch({
          id: 'home_reply_1',
          authToken: 'local',
          method: 'orchestration.reply',
          params: { id: handoffId, body: 'Received' },
          orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
          orchestrationRequestId: 'reply_request_1'
        })

      vi.mocked(peer.runtime.notifyMessageArrived).mockClear()
      const replied = await replyFromHome()
      expect(replied).toMatchObject({
        ok: true,
        result: {
          message: {
            run_id: homeRun.id,
            to_handle: `dispatch:${dispatch.id}`,
            subject: 'Re: Test',
            body: 'Received',
            thread_id: handoffId
          }
        }
      })
      expect(homeDb.getMessageById(handoffId)?.read).toBe(1)

      const delivered = peer.db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)
      expect(delivered).toHaveLength(1)
      expect(delivered[0]).toMatchObject({
        subject: 'Re: Test',
        body: 'Received',
        thread_id: handoffId,
        reply_to: handoffId
      })
      expect(peer.runtime.notifyMessageArrived).toHaveBeenCalledExactlyOnceWith(
        `dispatch:${dispatch.id}`,
        'status'
      )

      await expect(replyFromHome()).resolves.toMatchObject({ ok: true })
      expect(peer.db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(1)
    } finally {
      homeDb.close()
      peer.close()
    }
  })
})
