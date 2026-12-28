import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../../../rpc/methods/orchestration/rpc-test-harness'
import { eraseRpcMethods, type RpcContext } from '../../../rpc/core'
import { ORCHESTRATION_WORKER_STOP_METHODS } from '../../../rpc/methods/orchestration/worker/worker-stop'
import { ORCHESTRATION_WORKER_CONTROL_METHODS } from '../../../rpc/methods/orchestration/worker/worker-control'
import { routeRemoteOwnedCall } from './remote-owned-route'
import type { MessageRow } from '../../db/orchestration-records'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { forwardWorkerMail } from './remote-worker-reply'
import type { DispatchCreator } from '../../db/dispatch-depth'
import { checkPeerAccess } from '../../../rpc/methods/orchestration/access/peer-run-access'

const harness = createOrchestrationRpcHarness()
afterEach(() => harness.cleanup())

const FAR = 'dispatch:ctx_far00000001'
const REMOTE = 'ctx_remote000001'
const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_w1',
  name: 'build-box-1',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

type OrcaState = ReturnType<typeof harness.setup>

/** Workers of `runId` on this Orca, each attested by its own terminal, and the coordinator's pane. */
function attestedWorkers(orca: OrcaState, runId: string, handles: string[]) {
  const panes: Record<string, string> = { term_coord: harness.coordinatorPaneKey }
  const dispatches = handles.map((handle, i) => {
    const task = orca.db.tasks.createTask({ runId, spec: handle })
    const { dispatch } = orca.db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      taskId: task.id,
      maxDepth: 10,
      startOptions: { agent: 'codex' }
    })
    panes[handle] = `tab_${i}:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${i}`
    orca.db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey: panes[handle],
      processIncarnation: `runtime_test:${handle}:1`,
      worktreeId: 'worktree',
      effects: [],
      setupState: 'not_applicable'
    })
    orca.db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    return dispatch.id
  })
  vi.spyOn(orca.runtime.parts.records, 'getTerminalPaneKey').mockImplementation(
    (h) => panes[h] ?? null
  )
  vi.spyOn(
    orca.runtime.parts.orchestration,
    'verifyOrchestrationCompatibilityCaller'
  ).mockImplementation((evidence) => {
    const handle = evidence?.terminalHandle
    return handle && panes[handle]
      ? {
          hostScope: { kind: 'local', hostId: 'local' },
          terminalHandle: handle,
          paneKey: panes[handle],
          processIncarnation: `runtime_test:${handle}:1`,
          launchTokenHash: 'hash'
        }
      : null
  })
  const as = (handle: string): RpcContext => ({
    runtime: orca.runtime,
    orchestrationCompatibilityEvidence: {
      terminalHandle: handle,
      paneKey: panes[handle],
      launchToken: 'token'
    }
  })
  return { dispatches, as }
}

/** A paired server running two workers of a Run another Orca coordinates. */
function serverWithTwoWorkers() {
  const server = harness.setup(false)
  const peer = server.db.peerRuns.admitPeerRun({
    peerFingerprint: 'fingerprint_home',
    peerRun: { runId: 'run_home', conversationId: 'conv_home', label: 'Home' }
  })
  const {
    dispatches: [a, b],
    as
  } = attestedWorkers(server, peer.run_id, ['term_a', 'term_b'])
  const relayed = (): unknown[] =>
    server.db.db
      .prepare(
        'SELECT from_handle, subject FROM messages WHERE to_handle = ? AND payload IS NOT NULL'
      )
      .all(`run:${peer.run_id}`)
  return { server, peer, a, b, as, relayed }
}

/** The coordinator of a Run with a worker on a paired server and two workers here. */
function coordinatorWithRemoteWorker(creator: DispatchCreator = { kind: 'system' }) {
  const home = harness.setup(false)
  const run = home.db.runs.createRun({
    objective: 'o',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: harness.coordinatorPaneKey
  })
  const link = openRemoteRunLink(home.db, run.id, SERVER)
  reserveRemotePlacement(home.db, {
    link,
    taskId: 'task_0123456789ab',
    requestKey: 'k',
    create: { spec: 'w' },
    creator
  })
  recordRemoteStart(home.db, {
    conversationId: link.conversation_id,
    taskId: 'task_0123456789ab',
    dispatchId: REMOTE,
    requestKey: 'k',
    peerRunId: 'run_peer'
  })
  const {
    dispatches: [a],
    as
  } = attestedWorkers(home, run.id, ['term_a', 'term_b'])
  const forward = vi.fn(async (_method: string, _params: Record<string, unknown>) => ({
    message: { id: 'msg_there' }
  }))
  const send = (ctx: RpcContext, values: Record<string, unknown>, replyTo?: MessageRow) =>
    forwardWorkerMail(
      home.runtime,
      ctx,
      replyTo ? 'orchestration.reply' : 'orchestration.send',
      { link, dispatchId: REMOTE, replyTo },
      values,
      forward
    )
  const call = (ctx: RpcContext, method: string, values: Record<string, unknown>) =>
    forwardWorkerMail(home.runtime, ctx, method, { link, dispatchId: REMOTE }, values, forward)
  return { home, run, a, as, forward, send, call }
}

it('refuses teammate mail whose declared sender is a worker the caller is not', async () => {
  const { server, as, relayed } = serverWithTwoWorkers()

  await expect(
    harness.call(
      'orchestration.send',
      { from: 'term_b', to: FAR, type: 'status', subject: 'Ship it' },
      { runtime: server.runtime }
    )
  ).rejects.toMatchObject({ code: 'consumer_fenced' })
  await expect(
    harness.call(
      'orchestration.send',
      { from: 'term_b', to: FAR, type: 'status', subject: 'Ship it' },
      as('term_a')
    )
  ).rejects.toMatchObject({ code: 'consumer_fenced' })
  expect(relayed()).toEqual([])
})

it("refuses a worker's reply to teammate mail sent to another worker", async () => {
  const { server, peer, b, as, relayed } = serverWithTwoWorkers()
  const mail = server.db.messages.insertMessage({
    from: FAR,
    to: `dispatch:${b}`,
    type: 'status',
    subject: 'Credentials',
    runId: peer.run_id
  })

  await expect(
    harness.call('orchestration.reply', { from: 'term_a', id: mail.id, body: 'mine' }, as('term_a'))
  ).rejects.toMatchObject({ code: 'forbidden' })
  expect(server.db.inbox.getMessageById(mail.id)?.read).toBe(0)
  expect(relayed()).toEqual([])

  await harness.call(
    'orchestration.reply',
    { from: 'term_b', id: mail.id, body: 'ok' },
    as('term_b')
  )
  expect(relayed()).toMatchObject([
    { from_handle: 'term_b', subject: expect.stringContaining('Re: Credentials') }
  ])
})

it('never forwards a teammateFrom the caller declared to a paired server', async () => {
  const { as, forward, send } = coordinatorWithRemoteWorker()
  const mail = { to: `dispatch:${REMOTE}`, type: 'status', subject: 'hi' }

  await send(as('term_coord'), { ...mail, from: 'term_coord', teammateFrom: FAR })

  expect(forward).toHaveBeenCalledWith('orchestration.send', { ...mail, from: 'term_coord' })
})

it('refuses mail to a worker on a paired server from a caller that is neither its coordinator nor a teammate', async () => {
  const { as, forward, send } = coordinatorWithRemoteWorker()
  const mail = { to: `dispatch:${REMOTE}`, type: 'status', subject: 'hi' }

  await expect(
    send({ runtime: as('term_a').runtime }, { ...mail, from: 'term_x' })
  ).rejects.toMatchObject({
    code: 'forbidden'
  })
  await expect(
    send(as('term_a'), { ...mail, type: 'question', from: 'term_a' })
  ).rejects.toMatchObject({ code: 'forbidden' })
  expect(forward).not.toHaveBeenCalled()
})

it("refuses a reply to a paired server's worker's mail from a caller it was not sent to", async () => {
  const { home, run, a, as, forward, send } = coordinatorWithRemoteWorker()
  const original = home.db.messages.insertMessage({
    from: 'term_far',
    to: `dispatch:${a}`,
    type: 'status',
    subject: 'Credentials',
    runId: run.id,
    senderDispatchId: REMOTE
  })

  await expect(
    send(as('term_b'), { from: 'term_b', body: 'mine' }, original)
  ).rejects.toMatchObject({
    code: 'forbidden'
  })
  expect(forward).not.toHaveBeenCalled()
  expect(home.db.inbox.getMessageById(original.id)?.read).toBe(0)

  await send(as('term_a'), { from: 'term_a', body: 'ok' }, original)
  expect(forward).toHaveBeenCalledWith(
    'orchestration.send',
    expect.objectContaining({ subject: 'Re: Credentials', teammateFrom: `dispatch:${a}` })
  )
})

const TERM_A_PANE = 'tab_0:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0'

it.each(['orchestration.workerStop', 'orchestration.workerAbandon'])(
  '%s of a worker on a paired server is refused from a worker that did not start it',
  async (method) => {
    const { home, as } = coordinatorWithRemoteWorker()
    const callServer = vi.spyOn(home.runtime.parts.orchestration, 'callOrchestrationWorkerServer')
    const rpc = eraseRpcMethods([
      ...ORCHESTRATION_WORKER_STOP_METHODS,
      ...ORCHESTRATION_WORKER_CONTROL_METHODS
    ]).find((m) => m.name === method)!
    const params = { dispatch: REMOTE }

    await expect(
      routeRemoteOwnedCall(
        home.runtime,
        rpc,
        { id: 'r1', authToken: '', method, params },
        params,
        as('term_a')
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(callServer).not.toHaveBeenCalled()
  }
)

it.each([
  ['orchestration.workerRelease', {}],
  ['orchestration.approvalAnswer', { prompt: 'p', decision: 'deny', reason: 'no' }],
  ['orchestration.ask', { to: `dispatch:${REMOTE}`, question: 'q' }],
  ['orchestration.wakeAnswer', { generation: 0, verdict: 'go', wokeAt: 'w' }],
  ['orchestration.sessionArchiveSeal', { generation: 0 }]
])(
  '%s about a worker on a paired server is refused from a worker that did not start it',
  async (method, values) => {
    const { as, forward, call } = coordinatorWithRemoteWorker()

    await expect(
      call(as('term_a'), method, { dispatch: REMOTE, ...values, teammateFrom: FAR })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(forward).not.toHaveBeenCalled()

    await call(as('term_coord'), method, { dispatch: REMOTE, ...values, teammateFrom: FAR })
    expect(forward).toHaveBeenCalledWith(method, { dispatch: REMOTE, ...values })
  }
)

it('names the worker that started a worker on a paired server when it stops it there', async () => {
  const { a, as, forward, call } = coordinatorWithRemoteWorker({
    kind: 'terminal',
    handle: 'term_a',
    paneKey: TERM_A_PANE
  })

  await call(as('term_a'), 'orchestration.workerRelease', { dispatch: REMOTE })
  expect(forward).toHaveBeenCalledWith('orchestration.workerRelease', {
    dispatch: REMOTE,
    teammateFrom: `dispatch:${a}`
  })
  await expect(
    call(as('term_b'), 'orchestration.workerRelease', { dispatch: REMOTE })
  ).rejects.toMatchObject({ code: 'forbidden' })
})

it("refuses a relayed worker's call on a server unless it names a worker elsewhere about this Run's worker", () => {
  const { server, peer, a } = serverWithTwoWorkers()
  const other = server.db.runs.createRun({
    objective: 'o',
    coordinatorHandle: 'term_x',
    coordinatorPaneKey: null
  })
  const otherTask = server.db.tasks.createTask({ runId: other.id, spec: 'x' })
  const { dispatch: elsewhere } = server.db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    taskId: otherTask.id,
    maxDepth: 10,
    startOptions: { agent: 'codex' }
  })
  const caller = {
    kind: 'peer',
    address: 'peer:home',
    terminalHandle: 'peer:home',
    paneKey: 'peer:home',
    orcaSessionId: null,
    peerRun: peer
  } as const
  const stop = { kind: 'writes', targets: { dispatch: 'dispatch' } } as const

  expect(() =>
    checkPeerAccess(stop, { dispatch: a, teammateFrom: `dispatch:${a}` }, server.db, caller)
  ).toThrow(expect.objectContaining({ code: 'forbidden' }))
  expect(() =>
    checkPeerAccess(stop, { dispatch: elsewhere.id, teammateFrom: FAR }, server.db, caller)
  ).toThrow(expect.objectContaining({ code: 'dispatch_not_found' }))
  expect(checkPeerAccess(stop, { dispatch: a, teammateFrom: FAR }, server.db, caller)).toEqual({
    dispatch: a,
    teammateFrom: FAR
  })
})
