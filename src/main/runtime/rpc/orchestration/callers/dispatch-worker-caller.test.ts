import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withCodexTerminalServerIsolationEnv } from '#shared/agent-launch/startup/codex-terminal-server-isolation'
import { DISPATCH_CAPABILITY_ENV } from '#shared/orchestration/dispatch-capability'
import { stripInheritedOrcaIdentityEnv } from '../../../../pty/host-env/inherited-orca-identity-env'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../../orchestration/db/root-dispatch-test-fixture'
import { newDispatchCapability } from '../../../orchestration/db/worker-dispatch/worker-dispatch-capability'
import { rebindRestartedWorkerTerminal } from '../../../orchestration/db/worker-dispatch/worker-restart-resume'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { STATUS_METHODS } from '../../methods/host-management/status'
import { ORCHESTRATION_METHODS } from '../../methods/orchestration/orchestration'
import { denyRpcMethodForCaller } from '../../callers/rpc-caller-scope'
import { readRuntimeMetadata } from '../../server/runtime-metadata'
import { OrcaRuntimeRpcServer } from '../../server/runtime-rpc'
import { sendRequest } from '../../server/runtime-rpc-test-harness'

const methods = [...STATUS_METHODS, ...ORCHESTRATION_METHODS]
const REQUEST = '11111111-1111-4111-8111-111111111111'
const REQUEST_2 = '22222222-2222-4222-8222-222222222222'

type Worker = { dispatchId: string; taskId: string; handle: string; credential: string }

describe("a worker's own dispatch credential", () => {
  let userDataPath: string
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let server: OrcaRuntimeRpcServer
  let runId: string
  /** Handles no terminal answers to any more. */
  const gone = new Set<string>()

  beforeEach(async () => {
    gone.clear()
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-dispatch-worker-'))
    db = new OrchestrationDb(':memory:')
    runtime = new OrcaRuntimeService()
    runtime.setOrchestrationDb(db)
    // term_a_renamed is what a restarted Orca calls term_a.
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      gone.has(handle) ? null : `pane_${handle.replace('_renamed', '')}`
    )
    vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
      handle === 'term_b' ? 'process_2' : 'process_1'
    )
    server = new OrcaRuntimeRpcServer({ runtime, methods, userDataPath })
    await server.start()
    runId = db.runs.createRun({
      objective: 'test',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'pane_coordinator'
    }).id
  })

  afterEach(async () => {
    await server.stop()
    db.close()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const mint = (dispatchId: string) =>
    db.dispatchCredentials.mintDispatchCapability(dispatchId, 'codex')[DISPATCH_CAPABILITY_ENV]!

  function dispatchTo(
    handle: string,
    taskId = db.tasks.createTask({ spec: handle, runId }).id
  ): Worker {
    const { id } = createRootDispatch(db, taskId, handle, `pane_${handle}`)
    return { dispatchId: id, taskId, handle, credential: mint(id) }
  }

  /** A Dispatch as worker-start records it, which is what a retry or a follow-up needs. */
  const accept = (over: { taskId?: string; retryOf?: string; followUpOf?: string }) =>
    db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      startOptions: {},
      taskId: over.taskId ?? db.tasks.createTask({ spec: 'next', runId }).id,
      ...over
    }).dispatch

  function attach({ id, task_id }: ReturnType<typeof accept>, worker = {}) {
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: id,
      handle: 'term_a',
      paneKey: 'pane_term_a',
      processIncarnation: 'process_1',
      worktreeId: 'worktree',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'external',
      ...worker
    })
    db.workerDispatches.markWorkerDispatchReady(id)
    return { dispatchId: id, taskId: task_id }
  }

  const start = (over: Parameters<typeof accept>[0], worker = {}) => attach(accept(over), worker)

  async function call(
    credential: string,
    method: string,
    params: Record<string, unknown> = {},
    orchestrationRequestId?: unknown
  ): Promise<Record<string, unknown>> {
    const { endpoint } = readRuntimeMetadata(userDataPath)!.transports[0]!
    const { ok, result, error } = await sendRequest(endpoint, {
      id: 'req',
      authToken: credential,
      method,
      params,
      orchestrationRequestId,
      // Every call here also claims to be a chat's. Let through, that claim would outrank the Dispatch.
      orchestrationCompatibilityEvidence: {
        agentSessionId: 'another-chat',
        terminalHandle: 'term_c'
      }
    })
    return { ok, result, ...(typeof error === 'object' ? error : {}) }
  }

  const coordinatorMail = () => db.inbox.getAllMessagesForHandle(`run:${runId}`)

  const report = (
    { taskId, dispatchId }: Pick<Worker, 'taskId' | 'dispatchId'>,
    outcome = 'succeeded'
  ) => ({
    type: 'worker_done',
    subject: 'done',
    payload: JSON.stringify({ taskId, dispatchId, outcome })
  })

  it('calls only the reporting methods, and sets only their own params', async () => {
    const worker = dispatchTo('term_a')
    const refused: string[] = []
    for (const { name } of methods) {
      if ((await call(worker.credential, name)).code === 'forbidden') {
        refused.push(name)
      }
    }
    // reply is refused here for naming no mail of its own.
    expect(
      methods
        .map(({ name }) => name)
        .filter((name) => !refused.includes(name))
        .sort()
    ).toEqual([
      'orchestration.ask',
      'orchestration.check',
      'orchestration.requestShow',
      'orchestration.send',
      'orchestration.taskUpdate',
      'status.get'
    ])
    // It streams, and so skips the admission that refused the others.
    const screencast = 'browser.screencast'
    expect(
      denyRpcMethodForCaller({ kind: 'dispatch-worker' }, screencast, undefined, undefined)
    ).toContain(screencast)
    for (const [method, params] of [
      ['orchestration.send', { subject: 'x', to: 'dispatch:other' }],
      ['orchestration.send', { subject: 'x', type: 'question' }],
      ['orchestration.send', { subject: 'x', payload: '{"followUpOf":"ctx_other"}' }],
      ['orchestration.ask', { question: 'x', to: 'term_b' }],
      ['orchestration.taskUpdate', { id: worker.taskId, status: 'completed' }],
      ['orchestration.check', { run: runId }]
    ] as const) {
      expect(await call(worker.credential, method, params), JSON.stringify(params)).toMatchObject({
        code: 'forbidden'
      })
    }
    expect(
      await call(worker.credential, 'orchestration.send', { subject: 'x' }, ['x'])
    ).toMatchObject({ code: 'forbidden' })
  })

  it('learns only what reporting takes, and holds no call open', async () => {
    const { credential, taskId: id } = dispatchTo('term_a')
    const status = await call(credential, 'status.get')
    expect(status.result).toEqual({
      capabilities: expect.toSatisfy((names: string[]) =>
        names.every((name) => name.startsWith('orchestration.'))
      ),
      hostDescriptor: expect.anything()
    })
    // Without these its CLI sends no report.
    expect(status.result).toHaveProperty(
      'capabilities',
      expect.arrayContaining(['orchestration.contract.v1', 'orchestration.task-update-note.v1'])
    )
    // The Task's own record names the coordinator's terminal and process.
    const note = await call(credential, 'orchestration.taskUpdate', { id, note: 'x' })
    expect(note.result).toHaveProperty('task', { id, status: 'dispatched' })
    const question = { question: 'x?', wait: true }
    expect(await call(credential, 'orchestration.ask', question)).toMatchObject({ ok: true })
  })

  it('speaks only as the worker it was given to, and not for one that names itself', async () => {
    const a = dispatchTo('term_a')
    const b = dispatchTo('term_b')
    const alarm = { type: 'escalation', subject: 'x' }
    const claimed = { from: 'self', senderPaneKey: `pane_${b.handle}` }
    expect(await call(a.credential, 'orchestration.send', { ...alarm, ...claimed })).toMatchObject({
      ok: true
    })
    expect(coordinatorMail().map((message) => message.from_handle)).toEqual([a.handle])

    const [toA, toB] = [a, b].map(({ dispatchId }) =>
      db.messages.insertMessage({
        from: `run:${runId}`,
        to: `dispatch:${dispatchId}`,
        subject: 'x',
        runId
      })
    )
    for (const [method, params] of [
      // Shells in a tmux server that a's terminal started hold its credential, and b may work in one.
      ['orchestration.send', { ...alarm, from: b.handle }],
      ['orchestration.check', { terminal: `dispatch:${b.dispatchId}` }],
      ['orchestration.check', { terminal: 'term_nobody_knows' }],
      ['orchestration.send', report(b)],
      ['orchestration.send', report({ ...a, taskId: b.taskId })],
      ['orchestration.taskUpdate', { id: b.taskId, note: 'x' }],
      ['orchestration.check', { dispatch: b.dispatchId, all: true }],
      ['orchestration.reply', { id: toB!.id, body: 'x' }]
    ] as const) {
      expect(await call(a.credential, method, params), method).toMatchObject({ code: 'forbidden' })
    }
    // Its terminal also coordinates helpers, whose mail is not its Dispatch's.
    const { id: helpers } = db.runs.createRun({
      objective: 'helpers',
      coordinatorHandle: a.handle,
      coordinatorPaneKey: `pane_${a.handle}`
    })
    db.messages.insertMessage({
      from: 'term_c',
      to: `run:${helpers}`,
      subject: 'x',
      runId: helpers
    })
    for (const terminal of [a.handle, `${a.handle}_renamed`, `dispatch:${a.dispatchId}`]) {
      const mail = await call(a.credential, 'orchestration.check', { terminal, all: true })
      expect(mail).toMatchObject({ ok: true, result: { messages: [{ id: toA!.id }] } })
    }
    expect(db.dispatches.getDispatchContextById(b.dispatchId)?.status).toBe('dispatched')
  })

  it('ends with its Dispatch, and after that only repeats a report already recorded', async () => {
    const first = dispatchTo('term_a')
    const to = `dispatch:${first.dispatchId}`
    const mail = db.messages.insertMessage({ from: `run:${runId}`, to, subject: 'x', runId })
    const done = await call(first.credential, 'orchestration.send', report(first), REQUEST)
    expect(done).toMatchObject({ ok: true })
    const again = await call(first.credential, 'orchestration.send', report(first), REQUEST)
    expect(again.result).toMatchObject({ message: { id: coordinatorMail()[0]!.id } })
    expect(coordinatorMail()).toHaveLength(1)
    expect(
      await call(first.credential, 'orchestration.requestShow', { request: REQUEST })
    ).toMatchObject({ result: { state: 'completed' } })
    // Its CLI asks for this before it repeats anything.
    expect(await call(first.credential, 'status.get')).toMatchObject({ ok: true })

    for (const [method, params] of [
      ['orchestration.send', report(first)],
      ['orchestration.send', { type: 'status', subject: 'late' }],
      ['orchestration.ask', { question: 'late?' }],
      ['orchestration.check', { all: true }],
      ['orchestration.reply', { id: mail.id, body: 'late' }],
      ['orchestration.taskUpdate', { id: first.taskId, note: 'late' }]
    ] as const) {
      expect(await call(first.credential, method, params), method).toMatchObject({
        code: 'dispatch_inactive'
      })
    }
    // Told that its worker_done is in, another worker in the same tmux server would stop.
    const asked = { question: 'x', from: 'term_b' }
    expect(await call(first.credential, 'orchestration.ask', asked)).toMatchObject({
      code: 'forbidden'
    })
  })

  it('works once Orca has attached its worker, and ends as soon as that is told to stop', async () => {
    const dispatch = accept({})
    // Its terminal opens with it before Orca knows which terminal that is.
    const credential = mint(dispatch.id)
    const done = report({ dispatchId: dispatch.id, taskId: dispatch.task_id })
    const send = () => call(credential, 'orchestration.send', done, REQUEST)
    expect(await send()).toMatchObject({ code: 'dispatch_inactive' })
    attach(dispatch)

    // Orca dies with the report begun, not recorded; what it left is repeated while Orca starts again.
    vi.spyOn(db.messages, 'commitMessageMutation').mockImplementationOnce(() => {
      throw new Error('died')
    })
    vi.spyOn(db.mutationReceipts, 'discardPendingMutationReceipt').mockImplementationOnce(
      () => undefined
    )
    expect(await send()).toMatchObject({ message: 'died' })
    const { startupWorkerAuthority } = runtime
    const waits = vi.spyOn(startupWorkerAuthority, 'wait')
    startupWorkerAuthority.begin()
    // Nothing holds a worker whose terminal is back already.
    const status = { type: 'status', subject: 'x' }
    expect(await call(credential, 'orchestration.send', status)).toMatchObject({ ok: true })
    gone.add('term_a')
    expect(await call('dcap_made_up', 'orchestration.send', done)).toMatchObject({
      code: 'unauthorized'
    })
    // Its terminal is not back in time: held again, it would be judged too early.
    waits.mockResolvedValueOnce()
    const asked = { question: 'x', from: 'term_a' }
    expect(await call(credential, 'orchestration.ask', asked)).toMatchObject({
      code: 'worker_identity_changed'
    })
    expect(waits).toHaveBeenCalledOnce()
    const repeated = send()
    await vi.waitFor(() => expect(waits).toHaveBeenCalledTimes(2))
    db.workerStops.beginWorkerStop(dispatch.id, 'epoch')
    startupWorkerAuthority.finish()
    expect(await repeated).toMatchObject({ code: 'dispatch_inactive' })
    expect(coordinatorMail()).toEqual([])
  })

  it("cannot settle a retry with the first try's late report, nor read its receipts", async () => {
    const first = dispatchTo('term_a')
    await call(first.credential, 'orchestration.send', report(first, 'failed'), REQUEST)
    db.taskStatus.updateTaskStatus(first.taskId, 'ready')
    const retry = dispatchTo('term_a', first.taskId)

    expect(await call(first.credential, 'orchestration.send', report(first))).toMatchObject({
      code: 'dispatch_inactive'
    })
    expect(await call(first.credential, 'orchestration.send', report(retry))).toMatchObject({
      code: 'forbidden'
    })
    expect(db.dispatches.getDispatchContextById(retry.dispatchId)?.status).toBe('dispatched')
    expect(
      await call(retry.credential, 'orchestration.requestShow', { request: REQUEST })
    ).toMatchObject({ result: { state: 'absent' } })
  })

  it('goes on with a follow-up in the same process, but not with a retry there', async () => {
    const first = start({})
    const credential = mint(first.dispatchId)
    const send = (params: Record<string, unknown>, requestId?: string) =>
      call(credential, 'orchestration.send', params, requestId)
    const late = { type: 'escalation', subject: 'late' }
    const mail = db.messages.insertMessage({
      from: `run:${runId}`,
      to: `dispatch:${first.dispatchId}`,
      subject: 'before the follow-up',
      runId
    })

    expect(await send(report(first), REQUEST)).toMatchObject({ ok: true })
    // One that an Orca without the credential column ran in this process.
    const cut = accept({ followUpOf: first.dispatchId })
    db.db
      .prepare("UPDATE dispatch_contexts SET process_incarnation = 'process_1' WHERE id = ?")
      .run(cut.id)
    db.workerDispatches.failWorkerStart(
      cut.id,
      'awaiting_agent',
      'stopped before it reached the agent'
    )
    const next = start({ followUpOf: cut.id })
    expect(await call(credential, 'orchestration.reply', { id: mail.id, body: 'x' })).toMatchObject(
      { ok: true }
    )
    for (const [taskId, reported] of [
      [first.taskId, true],
      [cut.task_id, false]
    ] as const) {
      expect(await send({ ...late, payload: JSON.stringify({ taskId }) })).toMatchObject({
        code: 'dispatch_inactive',
        data: { reportRecorded: reported }
      })
    }
    // A late report that names no Dispatch could be about either.
    expect(await send({ ...late, type: 'worker_done' })).toMatchObject({ code: 'forbidden' })
    expect(await send(report(next, 'failed'), REQUEST)).toMatchObject({ code: 'request_mismatch' })
    expect(await send(report(next, 'failed'))).toMatchObject({ ok: true })

    db.taskStatus.updateTaskStatus(next.taskId, 'ready')
    const retry = start({ taskId: next.taskId, retryOf: next.dispatchId })
    expect(await send(late)).toMatchObject({ code: 'dispatch_inactive' })
    expect(await send(report(retry))).toMatchObject({ code: 'forbidden' })
  })

  it("is replaced in the worker's next agent process, where a request still counts once", async () => {
    const first = start({})
    const old = mint(first.dispatchId)
    const alarm = { type: 'escalation', subject: 'x' }
    await call(old, 'orchestration.send', alarm, REQUEST_2)
    await call(old, 'orchestration.send', report(first), REQUEST)

    // Orca stopped after it had opened that process's terminal, and before its agent was up.
    const second = { handle: 'term_b', paneKey: 'pane_term_b', processIncarnation: 'process_2' }
    const opened = accept({ followUpOf: first.dispatchId })
    const credential = mint(opened.id)
    db.workerTerminals.createWorkerTerminalResourceStatement({
      dispatchId: opened.id,
      worktreeId: 'worktree',
      terminalHandle: second.handle,
      ...second,
      ownership: 'owned'
    })
    db.workerDispatches.failWorkerStart(
      opened.id,
      'awaiting_agent',
      'stopped before its agent was up'
    )
    const next = start({ followUpOf: opened.id }, second)
    expect(await call(old, 'orchestration.send', alarm)).toMatchObject({
      code: 'dispatch_inactive'
    })
    expect(await call(old, 'orchestration.send', report(next))).toMatchObject({ code: 'forbidden' })
    expect(await call(credential, 'orchestration.send', alarm, REQUEST_2)).toMatchObject({
      code: 'dispatch_inactive'
    })
    const again = await call(credential, 'orchestration.send', report(first), REQUEST)
    expect(again.result).toMatchObject({ mutation: { replayed: true } })
    expect(coordinatorMail()).toHaveLength(2)

    // The first process may still get other work and mail, which neither credential is for.
    const cut = accept({})
    db.workerDispatches.failWorkerStart(
      cut.id,
      'awaiting_agent',
      'stopped before it reached the agent'
    )
    const other = start({ followUpOf: cut.id })
    expect(await call(old, 'orchestration.send', report(other))).toMatchObject({
      code: 'forbidden'
    })
    const mail = db.messages.insertMessage({
      from: `run:${runId}`,
      to: 'term_a',
      subject: 'x',
      runId
    })
    for (const [method, params] of [
      ['orchestration.send', report(other)],
      ['orchestration.reply', { id: mail.id, body: 'x' }]
    ] as const) {
      expect(await call(credential, method, params), method).toMatchObject({ code: 'forbidden' })
    }
    // Its first terminal's pane can be another worker's by now.
    const elsewhere = { ...alarm, from: 'term_a_renamed' }
    expect(await call(credential, 'orchestration.send', elsewhere)).toMatchObject({
      code: 'forbidden'
    })
    await call(credential, 'orchestration.send', report(next))
    expect(db.dispatches.getDispatchContextById(next.dispatchId)?.status).toBe('completed')
    // Agent Sleep wakes a worker as another process in the same pane.
    start({ followUpOf: next.dispatchId }, { ...second, processIncarnation: 'process_3' })
    expect(await call(credential, 'orchestration.send', alarm)).toMatchObject({
      code: 'dispatch_inactive'
    })
  })

  it('is replaced in the terminal a restart reopens the worker in', async () => {
    const effects = [
      { kind: 'terminal', role: 'setup', action: 'created', id: 'term_setup' },
      { kind: 'terminal', role: 'agent', action: 'created', id: 'term_a' }
    ]
    const worker = start({}, { terminalOwnership: 'created', effects })
    const lost = mint(worker.dispatchId)
    const { env, hash } = newDispatchCapability('codex')
    const own = env[DISPATCH_CAPABILITY_ENV]!
    const late = { type: 'status', subject: 'late' }
    const alarm = { type: 'escalation', subject: 'x' }
    await call(lost, 'orchestration.send', alarm, REQUEST)
    const resumed = { handle: 'term_b', paneKey: 'pane_term_b', processIncarnation: 'process_2' }
    rebindRestartedWorkerTerminal(db, { ...worker, ...resumed, capabilityHash: hash })
    expect(await call(lost, 'orchestration.send', late)).toMatchObject({ code: 'unauthorized' })
    // Its brief still names the terminal it had, not the one its workspace was set up in.
    expect(await call(own, 'orchestration.send', { ...late, from: 'term_a' })).toMatchObject({
      ok: true
    })
    expect(await call(own, 'orchestration.send', { ...late, from: 'term_setup' })).toMatchObject({
      code: 'forbidden'
    })
    const again = await call(own, 'orchestration.send', alarm, REQUEST)
    expect(again.result).toMatchObject({ mutation: { replayed: true } })
    expect(coordinatorMail()).toHaveLength(1)
  })

  it("reaches no process that others share, nor one started from its worker's", () => {
    expect(newDispatchCapability('opencode')).toEqual({ env: {}, hash: null })
    const { env } = newDispatchCapability('codex')
    const shared = { codexTerminalServerIsolation: false }
    for (const passedOn of [
      withCodexTerminalServerIsolationEnv(env, shared),
      stripInheritedOrcaIdentityEnv(env)
    ]) {
      expect(passedOn).not.toHaveProperty(DISPATCH_CAPABILITY_ENV)
    }
    expect(withCodexTerminalServerIsolationEnv(env, {})).toEqual(env)
  })
})
