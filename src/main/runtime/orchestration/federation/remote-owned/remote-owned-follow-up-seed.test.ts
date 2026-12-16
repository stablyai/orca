import { expect, it, vi } from 'vitest'
import { readTestHostJournal } from '../../../../native-chat/agent-session-journal/journal-observation.test-support'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  COORD,
  fixture,
  h
} from '../../../rpc/methods/orchestration/worker-start-card-contract-test-fixture'
import type { OrchestrationWorkerServer } from '../environment-transport'
import {
  adoptRemoteAttempt,
  recordRemoteStart,
  reserveRemotePlacement
} from '../../db/remote-owned/remote-placements'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { closeRemoteRunLink, openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { routeRemoteOwnedCall } from './remote-owned-route'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_g16',
  name: 'g16',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

function setup() {
  const { db, runtime } = h.setup(false)
  vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(SERVER)
  vi.spyOn(runtime, 'readMachineName').mockReturnValue('home')
  vi.spyOn(runtime.bots, 'list').mockReturnValue([])
  const callServer = vi.spyOn(runtime, 'callOrchestrationWorkerServer')
  const method = h.findMethod('orchestration.send')
  const caller = {
    sessionId: COORD,
    orcaSessionId: COORD,
    address: `orca_session_id:${COORD}`,
    workspaceId: 'repo::/first',
    terminalHandle: null,
    paneKey: null
  }
  const runId = db.createRun({
    objective: 'o',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: COORD
  }).id
  const link = openRemoteRunLink(db, runId, SERVER)
  reserveRemotePlacement(db, {
    link,
    taskId: 'task_0123456789ab',
    requestKey: 'k',
    create: { spec: 'w' },
    creator: { kind: 'session', orcaSessionId: COORD }
  })
  recordRemoteStart(db, {
    conversationId: link.conversation_id,
    taskId: 'task_0123456789ab',
    dispatchId: 'ctx_remote000001',
    agent: 'codex',
    requestKey: 'k',
    peerRunId: 'run_peer'
  })
  function send(answer: Record<string, unknown>, beforeAnswer?: () => void) {
    callServer.mockImplementationOnce(async () => {
      beforeAnswer?.()
      return answer
    })
    const params = {
      from: caller.address,
      to: 'dispatch:ctx_remote000001',
      subject: 'Review follow-up',
      body: 'Check the changes',
      type: 'dispatch'
    }
    return routeRemoteOwnedCall(
      runtime,
      method,
      { id: 'r1', authToken: '', method: 'orchestration.send', params },
      method.params ? method.params.parse(params) : params,
      { runtime, orchestrationCaller: caller }
    )
  }
  return { db, link, send }
}

it("fills in a follow-up the queue recorded first from the send's answer", async () => {
  const { db, link, send } = setup()
  const followUp = { taskId: 'task_followup0001', dispatchId: 'ctx_followup00001' }
  adoptRemoteAttempt(db, link, followUp)
  // Older rows can have padding on the prior agent and blanks on the new Dispatch.
  db.db
    .prepare(
      "UPDATE remote_dispatches SET agent = ' codex ' WHERE dispatch_id = 'ctx_remote000001'"
    )
    .run()
  db.db
    .prepare("UPDATE remote_dispatches SET agent = ' ', task_title = '' WHERE dispatch_id = ?")
    .run(followUp.dispatchId)
  await send({
    ...followUp,
    effects: [{ kind: 'worktree', action: 'reused', id: 'repo::/first' }]
  })
  expect(getRemoteDispatch(db, 'ctx_followup00001')).toMatchObject({
    creator_orca_session_id: COORD,
    agent: 'codex',
    task_title: 'Review follow-up',
    worktree_id: 'repo::/first'
  })
})

it('records only ready, newly launched follow-ups in the sending chat', async () => {
  const chat = await createQueuedMessageTestRig({ sessionId: COORD })
  fixture.rig = chat
  setStructuredAgentSessionHost(chat.host)
  const capture = vi.spyOn(chat.host, 'captureAgentStartDestination')
  const append = vi.spyOn(chat.host, 'appendAgentStart')
  const { db, link, send: forward } = setup()
  async function send(...args: Parameters<typeof forward>) {
    await forward(...args)
    // Each send reads its destination asynchronously before it queues the journal write.
    await Promise.all(capture.mock.results.map((result) => result.value))
    await new Promise((resolve) => setImmediate(resolve))
    await Promise.all(append.mock.results.map((result) => result.value))
  }
  await send({
    dispatchId: 'ctx_followup00001',
    taskId: 'task_followup0001',
    delivery: 'reopened',
    state: 'ready'
  })
  await send({
    dispatchId: 'ctx_followup00002',
    taskId: 'task_followup0002',
    delivery: 'started_fresh',
    followUpOf: 'ctx_followup00001',
    agent: '  ',
    launch: { effective: { agent: 'claude' } },
    state: 'ready'
  })
  await send({
    dispatchId: 'ctx_followup00003',
    taskId: 'task_followup0003',
    delivery: 'follow_up',
    agent: 'claude',
    state: 'ready'
  })
  expect(getRemoteDispatch(db, 'ctx_followup00002')?.agent).toBe('claude')
  expect(getRemoteDispatch(db, 'ctx_followup00003')?.agent).toBe('claude')
  // The server continued a Dispatch whose queue item has yet to reach home.
  await send({
    dispatchId: 'ctx_followup00009',
    taskId: 'task_followup0009',
    delivery: 'reopened',
    followUpOf: 'ctx_followup00008',
    agent: '  ',
    state: 'ready'
  })
  expect(getRemoteDispatch(db, 'ctx_followup00009')).toMatchObject({
    creator_orca_session_id: COORD,
    agent: 'codex'
  })
  await send({
    dispatchId: 'ctx_followup00004',
    taskId: 'task_followup0004',
    delivery: 'reopened',
    state: 'failed'
  })
  await send({ message: { id: 'msg_steered00001' } })
  await send({
    dispatchId: 'ctx_followup00006',
    taskId: 'task_followup0006',
    delivery: 'reopened',
    state: 'outcome_unknown'
  })
  await send({
    dispatchId: 'ctx_followup00007',
    taskId: 'task_followup0007',
    delivery: 'reopened',
    state: 'starting',
    stage: 'agent_starting'
  })
  await send(
    {
      dispatchId: 'ctx_followup00005',
      taskId: 'task_followup0005',
      delivery: 'reopened',
      state: 'ready'
    },
    () => closeRemoteRunLink(db, link.conversation_id, 'Pairing changed')
  )
  expect(getRemoteDispatch(db, 'ctx_followup00005')).toBeUndefined()

  const journal = await readTestHostJournal(chat.host, COORD)
  expect(
    journal.items.filter((item) => item.body.kind === 'agent-start').map((item) => item.body)
  ).toMatchObject([
    {
      dispatchId: 'ctx_followup00001',
      task: 'Check the changes',
      followUp: { of: 'ctx_remote000001', reopened: true },
      worker: {
        agent: 'codex',
        name: 'Review follow-up',
        host: 'g16',
        party: { address: 'dispatch:ctx_followup00001' }
      }
    },
    {
      dispatchId: 'ctx_followup00002',
      followUp: { of: 'ctx_followup00001', reopened: false },
      worker: { agent: 'claude', name: 'Review follow-up', host: 'g16' }
    },
    {
      dispatchId: 'ctx_followup00009',
      followUp: { of: 'ctx_followup00008', reopened: true },
      worker: { agent: 'codex', name: 'Review follow-up', host: 'g16' }
    }
  ])
})
