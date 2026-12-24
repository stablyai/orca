import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { receiptMailboxOwnershipHold } from '../delivery-hold/receipt-mailbox-ownership'
import { sendDeliveryHoldWarning } from '../../../rpc/methods/orchestration/messaging/send-delivery-hold'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  LAUNCH_TOKEN,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from './orchestration-mailbox-notification-test-harness'

const PARENT_PANE = '99999999-9999-4999-8999-999999999999:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const REMOTE_DISPATCH = 'ctx_remote_parent'
const FOREIGN_PANE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:cccccccc-cccc-4ccc-8ccc-cccccccccccc'

describe('a worker terminal that also coordinates a helper Run', () => {
  afterEach(() => {
    vi.useRealTimers()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  function parentDispatch(
    db: ReturnType<typeof createDatabase>,
    assigneeHandle: string,
    assigneePane: string,
    processIncarnation?: string
  ) {
    const parent = db.createRun({
      objective: 'parent',
      coordinatorHandle: 'term_parent',
      coordinatorPaneKey: PARENT_PANE
    })
    const task = db.createTask({ spec: 'worker task', runId: parent.id })
    return createRootDispatch(
      db,
      task.id,
      assigneeHandle,
      assigneePane,
      undefined,
      processIncarnation
    )
  }

  /** This host runs the worker for another Orca's Run; no local Dispatch row exists here. */
  function attachRemoteDispatch(
    db: ReturnType<typeof createDatabase>,
    runtime: OrcaRuntimeService
  ) {
    db.createRemoteDispatchAttachment({
      runId: 'run-home',
      dispatchId: REMOTE_DISPATCH,
      taskId: 'task_remote',
      homePeerFingerprint: 'home_peer',
      protocolVersion: 1,
      runtimeEpoch: runtime.getRuntimeId(),
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: 'attach_request',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'attach_payload'
      }
    })
    db.prepareRemoteAttachmentAuthority({
      dispatchId: REMOTE_DISPATCH,
      paneKey: PANE_KEY,
      processIncarnation: runtime.getTerminalProcessIncarnation(TERMINAL_HANDLE)!,
      worktreeId: WORKTREE_ID,
      terminalHandle: TERMINAL_HANDLE,
      setupState: 'not_applicable',
      effects: [],
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      terminalOwnership: 'created'
    })
    db.markRemoteAttachmentReady(REMOTE_DISPATCH)
  }

  function call(runtime: OrcaRuntimeService, method: string, params: Record<string, unknown>) {
    return new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
      id: 'req-dispatch-beside-helper',
      authToken: 'test-auth-token',
      method,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationCompatibilityEvidence: {
        terminalHandle: TERMINAL_HANDLE,
        paneKey: PANE_KEY,
        launchToken: LAUNCH_TOKEN
      },
      params
    })
  }

  function check(runtime: OrcaRuntimeService, params: Record<string, unknown>) {
    return call(runtime, 'orchestration.check', { terminal: TERMINAL_HANDLE, ...params })
  }

  function insertDispatchReply(
    db: ReturnType<typeof createDatabase>,
    dispatchId: string,
    runId: string
  ) {
    return db.insertMessage({
      from: 'term_parent',
      to: `dispatch:${dispatchId}`,
      subject: 'parent reply',
      type: 'status',
      runId
    })
  }

  it.each(['before', 'after'] as const)(
    'points at parent mail that arrives %s idle for a worker attached from another Orca',
    async (arrival) => {
      vi.useFakeTimers()
      const db = createDatabase('orca-remote-dispatch-beside-helper-')
      const harness = await createRuntime(db)
      attachRemoteDispatch(db, harness.runtime)
      createBoundRun(db, 'helper')
      const deliver = () => {
        const reply = insertDispatchReply(db, REMOTE_DISPATCH, 'run-home')
        harness.runtime.notifyMessageArrived(`dispatch:${REMOTE_DISPATCH}`, reply.type)
      }
      if (arrival === 'before') {
        deliver()
      }
      await driveToLiveIdle(harness.runtime)
      if (arrival === 'after') {
        deliver()
      }
      await vi.advanceTimersByTimeAsync(500)

      expect(harness.write).toHaveBeenCalledWith(
        PTY_ID,
        expect.stringContaining(`orchestration check --dispatch ${REMOTE_DISPATCH}`)
      )
      db.close()
    }
  )

  it('points at parent Dispatch mail that arrived before the idle edge', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-dispatch-beside-helper-idle-')
    const harness = await createRuntime(db)
    const dispatch = parentDispatch(db, TERMINAL_HANDLE, PANE_KEY)
    createBoundRun(db, 'helper')
    insertDispatchReply(db, dispatch.id, dispatch.run_id)

    await driveToLiveIdle(harness.runtime)
    await vi.advanceTimersByTimeAsync(500)

    expect(harness.write).toHaveBeenCalledWith(
      PTY_ID,
      expect.stringContaining(`orchestration check --dispatch ${dispatch.id}`)
    )
    db.close()
  })

  it('keeps the plain wake for a worker without a helper Run', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-dispatch-without-helper-')
    const harness = await createRuntime(db)
    const dispatch = parentDispatch(db, TERMINAL_HANDLE, PANE_KEY)
    insertDispatchReply(db, dispatch.id, dispatch.run_id)

    await driveToLiveIdle(harness.runtime)
    await vi.advanceTimersByTimeAsync(500)

    expect(harness.write).toHaveBeenCalledWith(
      PTY_ID,
      expect.stringContaining(`orchestration check --terminal ${TERMINAL_HANDLE}`)
    )
    db.close()
  })

  it('does not type a pointer for a Dispatch owned by another terminal', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-foreign-dispatch-')
    const harness = await createRuntime(db)
    const foreign = parentDispatch(db, 'term_other', FOREIGN_PANE)
    createBoundRun(db, 'helper')
    await driveToLiveIdle(harness.runtime)

    const reply = insertDispatchReply(db, foreign.id, foreign.run_id)
    harness.runtime.notifyMessageArrived(`dispatch:${foreign.id}`, reply.type)
    await vi.advanceTimersByTimeAsync(500)

    const typed = harness.write.mock.calls.map(([, payload]) => String(payload)).join('\n')
    expect(typed).not.toContain(foreign.id)
    db.close()
  })

  it.each(['local', 'remote'] as const)(
    'reads %s parent mail when a waiting check names its Dispatch',
    async (kind) => {
      const db = createDatabase('orca-dispatch-check-')
      const { runtime } = await createRuntime(db)
      const parent =
        kind === 'local'
          ? parentDispatch(db, TERMINAL_HANDLE, PANE_KEY)
          : { id: REMOTE_DISPATCH, run_id: 'run-home' }
      if (kind === 'remote') {
        attachRemoteDispatch(db, runtime)
      }
      createBoundRun(db, 'helper')
      const reply = insertDispatchReply(db, parent.id, parent.run_id)

      expect(
        await check(runtime, { dispatch: parent.id, wait: true, timeoutMs: 1000 })
      ).toMatchObject({
        ok: true,
        result: { count: 1, messages: [expect.objectContaining({ id: reply.id })] }
      })
      db.close()
    }
  )

  it('keeps a named wait on the Dispatch when a helper Run is created during it', async () => {
    const db = createDatabase('orca-dispatch-wait-then-helper-')
    const { runtime } = await createRuntime(db)
    const parent = parentDispatch(db, TERMINAL_HANDLE, PANE_KEY)
    const waits = vi.spyOn(runtime, 'waitForMessage')
    const named = check(runtime, { dispatch: parent.id, wait: true, timeoutMs: 5000 })
    const plain = check(runtime, { wait: true, timeoutMs: 5000 })
    await vi.waitFor(() => expect(waits).toHaveBeenCalledTimes(2))

    expect(
      await call(runtime, 'orchestration.runCreate', { from: TERMINAL_HANDLE, objective: 'helper' })
    ).toMatchObject({ ok: true })
    // The default inbox moved to the helper Run, so only the plain wait ends.
    expect(await plain).toMatchObject({ ok: true, result: { cancelled: true, count: 0 } })

    const reply = insertDispatchReply(db, parent.id, parent.run_id)
    runtime.notifyMessageArrived(`dispatch:${parent.id}`, reply.type)
    expect(await named).toMatchObject({
      ok: true,
      result: { count: 1, messages: [expect.objectContaining({ id: reply.id })] }
    })
    db.close()
  })

  it('acknowledges a named Dispatch delivery without taking the next batch', async () => {
    const db = createDatabase('orca-dispatch-ack-')
    const { runtime } = await createRuntime(db)
    const parent = parentDispatch(db, TERMINAL_HANDLE, PANE_KEY)
    createBoundRun(db, 'helper')
    insertDispatchReply(db, parent.id, parent.run_id)
    const taken = await check(runtime, { dispatch: parent.id })
    expect(taken).toMatchObject({ ok: true, result: { deliveryId: expect.any(String) } })
    const deliveryId = taken.ok ? Reflect.get(Object(taken.result), 'deliveryId') : undefined
    const next = insertDispatchReply(db, parent.id, parent.run_id)

    expect(await check(runtime, { dispatch: parent.id, ack: deliveryId })).toMatchObject({
      ok: true,
      result: { acknowledged: deliveryId, count: 0 }
    })
    expect(db.getMessageById(next.id)?.read).toBe(0)
    db.close()
  })

  it('reports no held delivery for the parent Dispatch, only for a foreign one', async () => {
    const db = createDatabase('orca-dispatch-receipt-')
    const { runtime } = await createRuntime(db)
    const parent = parentDispatch(db, TERMINAL_HANDLE, PANE_KEY)
    const foreign = parentDispatch(db, 'term_other', FOREIGN_PANE)
    const helper = createBoundRun(db, 'helper')
    await driveToLiveIdle(runtime)

    expect(await sendDeliveryHoldWarning(runtime, db, `dispatch:${parent.id}`)).toBeNull()
    const terminal = { handle: TERMINAL_HANDLE, paneKeys: [PANE_KEY] }
    expect(receiptMailboxOwnershipHold(db, terminal, `dispatch:${foreign.id}`)).toEqual({
      kind: 'not-read',
      terminal: TERMINAL_HANDLE,
      reads: `run:${helper.id}`
    })
    db.close()
  })

  it.each(['local', 'remote'] as const)(
    'tells a worker its completed %s Dispatch has nothing to read, not to stop',
    async (kind) => {
      const db = createDatabase('orca-completed-dispatch-check-')
      const { runtime } = await createRuntime(db)
      let dispatchId = REMOTE_DISPATCH
      if (kind === 'local') {
        const process = runtime.getTerminalProcessIncarnation(TERMINAL_HANDLE)!
        dispatchId = parentDispatch(db, TERMINAL_HANDLE, PANE_KEY, process).id
        db.completeDispatch(dispatchId)
      } else {
        attachRemoteDispatch(db, runtime)
        db.settleRemoteAttachmentInRelayTransaction(REMOTE_DISPATCH, 'succeeded')
      }
      const helper = createBoundRun(db, 'helper')
      const helperMail = db.insertMessage({
        from: 'term_helper',
        to: `run:${helper.id}`,
        subject: 'helper report',
        type: 'status',
        runId: helper.id
      })

      expect(await check(runtime, { dispatch: dispatchId })).toMatchObject({
        ok: true,
        result: { dispatchId, count: 0, next: expect.stringContaining('is finished') }
      })
      expect(db.getMessageById(helperMail.id)?.read).toBe(0)
      db.close()
    }
  )

  it.each(['failed', 'completed by an earlier process'] as const)(
    'still stops a worker whose named Dispatch was %s',
    async (ending) => {
      const db = createDatabase('orca-superseded-dispatch-check-')
      const { runtime } = await createRuntime(db)
      const process = runtime.getTerminalProcessIncarnation(TERMINAL_HANDLE)!
      const parent = parentDispatch(
        db,
        TERMINAL_HANDLE,
        PANE_KEY,
        ending === 'failed' ? process : 'earlier-process'
      )
      if (ending === 'failed') {
        db.failDispatch(parent.id, 'worker lost')
      } else {
        db.completeDispatch(parent.id)
      }
      createBoundRun(db, 'helper')

      expect(await check(runtime, { dispatch: parent.id })).toMatchObject({
        ok: false,
        error: { code: 'consumer_fenced' }
      })
      db.close()
    }
  )

  it('refuses a named Dispatch this terminal does not own', async () => {
    const db = createDatabase('orca-foreign-dispatch-check-')
    const { runtime } = await createRuntime(db)
    const foreign = parentDispatch(db, 'term_other', FOREIGN_PANE)
    createBoundRun(db, 'helper')

    expect(await check(runtime, { dispatch: foreign.id })).toMatchObject({
      ok: false,
      error: { code: 'consumer_fenced' }
    })
    db.close()
  })
})
