// After a restart reissues a surviving worker PTY's handle, the worker keeps using its env handle: as a
// finished (kept-open) worker asking its coordinator, and as a worker for another computer's Run.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { MessageWake } from '../../../../orchestration/mailbox/runtime-message-waiters'

const STALE_HANDLE = 'term_exported-before-restart'
const REMINTED_HANDLE = 'term_reissued-after-restart'
const WORKER_PANE = 'tab_worker:11111111-1111-4111-8111-111111111111'
const PTY_ID = 'wt::/repo/worker@@restored1'
const INCARNATION = `${PTY_ID}:inc-original`
const REPLACEMENT = `${PTY_ID}:inc-replacement`
const HOST_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })
const REMOTE_DISPATCH = 'ctx_remote_restart'

describe('restart-reissued worker handle across finished and federated Dispatches', () => {
  const harness = createOrchestrationRpcHarness()
  const { coordinatorPaneKey } = harness
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let ctx: RpcContext
  // What the runtime records for the worker pane; a test swaps it to model a replacement process.
  let paneIncarnation = INCARNATION

  afterEach(() => {
    harness.cleanup()
    paneIncarnation = INCARNATION
  })

  function setupRuntime(): void {
    ;({ db, runtime, ctx } = harness.setup())
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_coord' ? coordinatorPaneKey : handle === REMINTED_HANDLE ? WORKER_PANE : null
    )
    vi.mocked(runtime.parts.records.getTerminalProcessIncarnation).mockImplementation((handle) =>
      handle === REMINTED_HANDLE ? paneIncarnation : null
    )
    vi.spyOn(runtime.parts.records, 'getTerminalHandleForPaneKey').mockImplementation((paneKey) =>
      paneKey === WORKER_PANE ? REMINTED_HANDLE : null
    )
    vi.spyOn(runtime.parts.records, 'resolveTerminalHandleByProcessIncarnation').mockImplementation(
      (incarnation, hostScope) =>
        incarnation === paneIncarnation && hostScope === HOST_SCOPE ? REMINTED_HANDLE : null
    )
    vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})
    vi.spyOn(runtime, 'waitForMessage').mockResolvedValue('timed_out')
  }

  function setupLocalWorker(): { taskId: string; dispatchId: string } {
    setupRuntime()
    const task = db.tasks.createTask({ spec: 'kept-open worker spanning a restart' })
    const dispatch = createRootDispatch(
      db,
      task.id,
      STALE_HANDLE,
      WORKER_PANE,
      undefined,
      INCARNATION
    )
    db.db
      .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
      .run(HOST_SCOPE, dispatch.id)
    return { taskId: task.id, dispatchId: dispatch.id }
  }

  /** This host runs the worker for another computer's Run; no local Dispatch row exists here. */
  function setupFederatedWorker(): void {
    setupRuntime()
    db.remoteAttachments.createRemoteDispatchAttachment({
      runId: 'run-home',
      dispatchId: REMOTE_DISPATCH,
      taskId: 'task_remote_restart',
      homePeerFingerprint: 'home_peer',
      protocolVersion: 1,
      runtimeEpoch: runtime.parts.host.getRuntimeId(),
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: 'attach_request',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'attach_payload'
      }
    })
    db.remoteAuthority.prepareRemoteAttachmentAuthority({
      dispatchId: REMOTE_DISPATCH,
      paneKey: WORKER_PANE,
      processIncarnation: INCARNATION,
      worktreeId: 'repo::remote-worktree',
      terminalHandle: STALE_HANDLE,
      setupState: 'not_applicable',
      effects: [],
      hostScope: HOST_SCOPE,
      terminalOwnership: 'created'
    })
    db.remoteAuthority.markRemoteAttachmentReady(REMOTE_DISPATCH)
  }

  const workerEnv = (): RpcContext => ({
    ...ctx,
    orchestrationCompatibilityEvidence: {
      terminalHandle: STALE_HANDLE,
      paneKey: WORKER_PANE,
      launchToken: 'launch-token'
    }
  })

  const ask = (params: Record<string, unknown> = { question: 'Proceed?' }) =>
    harness.call('orchestration.ask', { from: STALE_HANDLE, timeoutMs: 1, ...params }, workerEnv())

  /** The plain `orchestration check` an Orca wake types: the env handle and pane, nothing else. */
  const check = (from: string = STALE_HANDLE, env: RpcContext = workerEnv()) =>
    harness.call('orchestration.check', { terminal: from, terminalPaneKey: WORKER_PANE }, env)

  const askedId = (asked: unknown): string =>
    asked && typeof asked === 'object' && 'messageId' in asked ? String(asked.messageId) : ''

  const checkedBodies = (checked: unknown): string[] =>
    checked &&
    typeof checked === 'object' &&
    'messages' in checked &&
    Array.isArray(checked.messages)
      ? checked.messages.map((message: { body?: unknown }) => String(message.body))
      : []

  /** The Run home answers the worker's question; the answer lands in its Dispatch mail. */
  const importRemoteAnswer = (questionId: string) =>
    harness.call(
      'orchestration.federationImport',
      {
        dispatchId: REMOTE_DISPATCH,
        items: [
          {
            dispatch_id: REMOTE_DISPATCH,
            direction: 'to_worker',
            sequence: 1,
            message_id: 'relay_answer',
            kind: 'reply',
            payload: JSON.stringify({
              questionId,
              answerMessageId: 'msg_remote_answer',
              body: 'Approved'
            })
          }
        ]
      },
      { ...ctx, authenticatedCallerFingerprint: 'home_peer' }
    )

  const remoteAnswerUnread = () =>
    db.inbox.getUnreadMessages(`dispatch:${REMOTE_DISPATCH}`).some((m) => m.body === 'Approved')

  const remoteRelayKinds = () =>
    db.relayReports
      .listFederationRelay({ dispatchId: REMOTE_DISPATCH, direction: 'to_home', afterSequence: 0 })
      .map((item) => item.kind)

  describe('worker for another computer', () => {
    describe('answer to a default (nonblocking) question', () => {
      it('is not handed to the stale handle once another Dispatch owns the pane', async () => {
        setupFederatedWorker()
        const asked = await ask({ question: 'Proceed?', wait: false })
        await importRemoteAnswer(askedId(asked))
        db.relayItems.settleRemoteAttachmentInRelayTransaction(REMOTE_DISPATCH, 'succeeded')
        const next = db.tasks.createTask({ spec: 'next work in the same terminal' })
        const successor = createRootDispatch(
          db,
          next.id,
          REMINTED_HANDLE,
          WORKER_PANE,
          undefined,
          INCARNATION
        )
        db.messages.insertMessage({
          from: 'term_coord',
          to: `dispatch:${successor.id}`,
          subject: 'successor instructions',
          body: 'New local instructions',
          runId: successor.run_id
        })
        const successorUnread = () =>
          db.inbox
            .getUnreadMessages(`dispatch:${successor.id}`)
            .some((m) => m.body === 'New local instructions')

        // Neither the old answer nor the successor's instructions, in any check mode.
        await expect(check()).rejects.toMatchObject({ code: 'dispatch_inactive' })
        await expect(
          harness.call(
            'orchestration.check',
            { terminal: STALE_HANDLE, terminalPaneKey: WORKER_PANE, peek: true },
            workerEnv()
          )
        ).rejects.toMatchObject({ code: 'dispatch_inactive' })
        expect(remoteAnswerUnread()).toBe(true)
        expect(successorUnread()).toBe(true)

        // The successor's own current handle still takes its instructions.
        expect(checkedBodies(await check(REMINTED_HANDLE, ctx))).toContain('New local instructions')
        expect(successorUnread()).toBe(false)
      })
    })

    describe('after its remote Dispatch finished and local work began', () => {
      function setupLocalWorkAfterRemoteHistory(handle: string): {
        taskId: string
        dispatchId: string
      } {
        setupFederatedWorker()
        db.relayItems.settleRemoteAttachmentInRelayTransaction(REMOTE_DISPATCH, 'succeeded')
        const task = db.tasks.createTask({ spec: 'local work after the remote Dispatch finished' })
        const dispatch = createRootDispatch(
          db,
          task.id,
          handle,
          WORKER_PANE,
          undefined,
          INCARNATION
        )
        db.db
          .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
          .run(HOST_SCOPE, dispatch.id)
        return { taskId: task.id, dispatchId: dispatch.id }
      }

      const currentEnv = (): RpcContext => ({
        ...ctx,
        orchestrationCompatibilityEvidence: {
          terminalHandle: REMINTED_HANDLE,
          paneKey: WORKER_PANE,
          launchToken: 'launch-token'
        }
      })

      it.each([
        ['its stale env handle', STALE_HANDLE],
        ['its current handle', REMINTED_HANDLE]
      ])('settles the local Task on a default worker_done from %s', async (_label, handle) => {
        const { taskId, dispatchId } = setupLocalWorkAfterRemoteHistory(handle)

        await expect(
          harness.call(
            'orchestration.send',
            {
              from: handle,
              subject: 'done',
              type: 'worker_done',
              payload: JSON.stringify({ taskId, dispatchId, outcome: 'succeeded' })
            },
            handle === STALE_HANDLE ? workerEnv() : currentEnv()
          )
        ).resolves.toBeDefined()

        expect(db.tasks.getTask(taskId)?.status).toBe('completed')
        expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('completed')
        expect(remoteRelayKinds()).toEqual([])
      })

      it('still refuses mail that names the finished remote Dispatch', async () => {
        setupLocalWorkAfterRemoteHistory(STALE_HANDLE)

        await expect(
          harness.call(
            'orchestration.send',
            {
              from: STALE_HANDLE,
              to: `dispatch:${REMOTE_DISPATCH}`,
              subject: 'late',
              type: 'status'
            },
            workerEnv()
          )
        ).rejects.toMatchObject({ code: 'run_home_unreachable' })
      })
    })
  })

  describe('stale local check that recovery refuses', () => {
    it('does not take a reply that arrives after its process was replaced mid-wait', async () => {
      const { dispatchId } = setupLocalWorker()
      const run = db.dispatches.getDispatchContextById(dispatchId)?.run_id
      vi.spyOn(runtime, 'waitForMessage').mockImplementation(async () => {
        // Same assignment, new process in the pane, then the delayed reply lands.
        paneIncarnation = REPLACEMENT
        db.messages.insertMessage({
          from: 'term_coord',
          to: `dispatch:${dispatchId}`,
          subject: 'late',
          body: 'Delayed reply',
          runId: run
        })
        return new MessageWake()
      })

      await expect(
        harness.call(
          'orchestration.check',
          { terminal: STALE_HANDLE, terminalPaneKey: WORKER_PANE, wait: true },
          workerEnv()
        )
      ).rejects.toMatchObject({ code: 'consumer_fenced' })
      expect(
        db.inbox.getUnreadMessages(`dispatch:${dispatchId}`).some((m) => m.body === 'Delayed reply')
      ).toBe(true)
    })

    it('still serves a legacy Dispatch that recorded no process by its pane', async () => {
      setupRuntime()
      const task = db.tasks.createTask({ spec: 'legacy worker without a recorded process' })
      const legacy = createRootDispatch(db, task.id, STALE_HANDLE, WORKER_PANE)
      db.messages.insertMessage({
        from: 'term_coord',
        to: `dispatch:${legacy.id}`,
        subject: 'legacy',
        body: 'Legacy instructions',
        runId: legacy.run_id
      })

      expect(checkedBodies(await check(STALE_HANDLE, ctx))).toContain('Legacy instructions')
    })
  })
})
