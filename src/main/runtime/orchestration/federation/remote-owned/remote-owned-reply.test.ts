import { afterEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../../db/orchestration-db'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_w1',
  name: 'build-vm-1',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const PANE = 'tab_a:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const db = new OrchestrationDb(':memory:')
afterEach(() => db.close())

it("sends a reply to a paired server's worker's mail to its Dispatch there", async () => {
  const runtime = new OrcaRuntimeService(null)
  const pane = (handle: string): string | null => (handle === 'term_lead' ? PANE : null)
  vi.spyOn(runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)
  vi.spyOn(runtime.parts.records, 'getLiveTerminalPaneKey').mockImplementation(pane)
  vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation(pane)
  vi.spyOn(runtime.parts.orchestration, 'resolveOrchestrationWorkerServer').mockResolvedValue(
    SERVER
  )
  const call = vi
    .spyOn(runtime.parts.orchestration, 'callOrchestrationWorkerServer')
    .mockResolvedValue({ message: { id: 'msg_there' } })
  runtime.parts.crew.setOrchestrationDb(db)
  const run = db.runs.createRun({
    objective: 'o',
    coordinatorHandle: 'term_lead',
    coordinatorPaneKey: PANE
  })
  const link = openRemoteRunLink(db, run.id, SERVER)
  reserveRemotePlacement(db, {
    link,
    taskId: 'task_0123456789ab',
    requestKey: 'k',
    create: { spec: 'w' },
    creator: { kind: 'system' }
  })
  recordRemoteStart(db, {
    conversationId: link.conversation_id,
    taskId: 'task_0123456789ab',
    dispatchId: 'ctx_remote000001',
    requestKey: 'k',
    peerRunId: 'run_peer'
  })
  // As imported from the server's queue: from its worker's terminal there, which may since be gone.
  db.messages.insertMessage({
    id: 'msg_from_worker',
    from: 'term_far',
    to: `run:${run.id}`,
    subject: 'progress',
    type: 'status',
    runId: run.id,
    senderDispatchId: 'ctx_remote000001'
  })

  const reply = await new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
    id: 'r1',
    authToken: 'local',
    orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
    orchestrationRequestId: 'request_1',
    method: 'orchestration.reply',
    params: { from: 'term_lead', id: 'msg_from_worker', body: 'ok' }
  })

  expect(reply).toMatchObject({ ok: true, result: { message: { id: 'msg_there' } } })
  expect(call.mock.calls.map(([, method, params]) => [method, params])).toEqual([
    [
      'orchestration.send',
      {
        to: 'dispatch:ctx_remote000001',
        type: 'status',
        subject: 'Re: progress',
        body: 'ok',
        threadId: 'msg_from_worker'
      }
    ]
  ])
  expect(db.inbox.getUnreadMessages(`run:${run.id}`)).toEqual([])
})
