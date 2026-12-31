// A restart-recovered worker stays pinned to the exact Dispatch, terminal, host and process it was
// recovered as. These cover the fences after entry: answers taken by a waiting ask, a federated
// Dispatch's mail when the caller loses it, custody across both Dispatch stores, and an ambiguous record.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { resolveWorkerReporterIdentity } from '../../../../orchestration/workers/reports/reminted-worker-reporter'
import { MessageWake } from '../../../../orchestration/mailbox/runtime-message-waiters'

const STALE_HANDLE = 'term_exported-before-restart'
const REMINTED_HANDLE = 'term_reissued-after-restart'
const WORKER_PANE = 'tab_worker:33333333-3333-4333-8333-333333333333'
const OTHER_PANE = 'tab_other:55555555-5555-4555-8555-555555555555'
const PTY_ID = 'wt::/repo/worker@@restored2'
const INCARNATION = `${PTY_ID}:inc-original`
const REPLACEMENT = `${PTY_ID}:inc-replacement`
const HOST_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })
const REMOTE_DISPATCH = 'ctx_remote_fences'

describe('restart-recovered worker fences after entry', () => {
  const harness = createOrchestrationRpcHarness()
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
      handle === 'term_coord'
        ? harness.coordinatorPaneKey
        : handle === REMINTED_HANDLE
          ? WORKER_PANE
          : null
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

  function setupLocalWorker(handle = STALE_HANDLE, paneKey = WORKER_PANE): { dispatchId: string } {
    const task = db.tasks.createTask({ spec: 'worker spanning a restart' })
    const dispatch = createRootDispatch(db, task.id, handle, paneKey, undefined, INCARNATION)
    db.db
      .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
      .run(HOST_SCOPE, dispatch.id)
    return { dispatchId: dispatch.id }
  }

  /** This host runs a worker for another computer's Run; no local Dispatch row exists here. */
  function setupFederatedWorker(
    handle = STALE_HANDLE,
    paneKey = WORKER_PANE,
    dispatchId = REMOTE_DISPATCH
  ): void {
    db.remoteAttachments.createRemoteDispatchAttachment({
      runId: 'run-home',
      dispatchId,
      taskId: 'task_remote_fences',
      homePeerFingerprint: 'home_peer',
      protocolVersion: 1,
      runtimeEpoch: runtime.parts.host.getRuntimeId(),
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: `attach_request_${dispatchId}`,
        method: 'orchestration.federationAttachStart',
        payloadHash: 'attach_payload'
      }
    })
    db.remoteAuthority.prepareRemoteAttachmentAuthority({
      dispatchId,
      paneKey,
      processIncarnation: INCARNATION,
      worktreeId: 'repo::remote-worktree',
      terminalHandle: handle,
      setupState: 'not_applicable',
      effects: [],
      hostScope: HOST_SCOPE,
      terminalOwnership: 'created'
    })
    db.remoteAuthority.markRemoteAttachmentReady(dispatchId)
  }

  const workerEnv = (): RpcContext => ({
    ...ctx,
    orchestrationCompatibilityEvidence: {
      terminalHandle: STALE_HANDLE,
      paneKey: WORKER_PANE,
      launchToken: 'launch-token'
    }
  })

  const ask = (params: Record<string, unknown>) =>
    harness.call('orchestration.ask', { from: STALE_HANDLE, ...params }, workerEnv())

  /** The question this Dispatch's waiting ask just created. */
  const askedQuestionId = (dispatchId: string): string => {
    const row: unknown = db.db
      .prepare('SELECT message_id FROM question_threads WHERE dispatch_id = ?')
      .get(dispatchId)
    return row && typeof row === 'object' && 'message_id' in row ? String(row.message_id) : ''
  }

  const answerRead = (questionId: string) => {
    const answer = db.questions.getQuestion(questionId)?.answer_message_id
    return answer ? db.inbox.getMessageById(answer)?.read : undefined
  }

  describe('a waiting ask', () => {
    it('leaves a local answer unread when the recovered process was replaced mid-wait', async () => {
      setupRuntime()
      const { dispatchId } = setupLocalWorker()
      let questionId = ''
      vi.spyOn(runtime, 'waitForMessage').mockImplementation(async () => {
        questionId = askedQuestionId(dispatchId)
        paneIncarnation = REPLACEMENT
        await harness.call(
          'orchestration.reply',
          { id: questionId, body: 'Late local answer', from: 'term_coord' },
          ctx
        )
        return new MessageWake()
      })

      await expect(ask({ question: 'Proceed?', timeoutMs: 60_000 })).rejects.toMatchObject({
        code: 'consumer_fenced'
      })
      expect(db.questions.getQuestion(questionId)?.dispatch_id).toBe(dispatchId)
      expect(answerRead(questionId)).toBe(0)
    })
  })

  it('recovers nothing when the handle has two working Dispatches, even named by a question', () => {
    setupRuntime()
    const { dispatchId } = setupLocalWorker()
    // A federated Dispatch still working for the same stale handle, recorded in another pane.
    setupFederatedWorker(STALE_HANDLE, OTHER_PANE)

    const reporter = resolveWorkerReporterIdentity(runtime, db, {
      from: STALE_HANDLE,
      authority: undefined,
      sessionCaller: undefined,
      evidence: workerEnv().orchestrationCompatibilityEvidence,
      candidateDispatchId: dispatchId
    })

    expect(reporter.recovered).toBeNull()
  })

  it('refuses a re-read that finds the recorded process under another terminal handle', () => {
    setupRuntime()
    setupLocalWorker()
    const reporter = resolveWorkerReporterIdentity(runtime, db, {
      from: STALE_HANDLE,
      authority: undefined,
      sessionCaller: undefined,
      evidence: workerEnv().orchestrationCompatibilityEvidence
    })
    expect(reporter.processIncarnation()).toBe(INCARNATION)

    // Same pane, host and process, but the runtime now answers with yet another terminal handle.
    const reissuedAgain = 'term_reissued-again'
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === reissuedAgain ? WORKER_PANE : null
    )
    vi.mocked(runtime.parts.records.getTerminalProcessIncarnation).mockImplementation((handle) =>
      handle === reissuedAgain ? paneIncarnation : null
    )
    vi.spyOn(runtime.parts.records, 'resolveTerminalHandleByProcessIncarnation').mockImplementation(
      (incarnation, hostScope) =>
        incarnation === paneIncarnation && hostScope === HOST_SCOPE ? reissuedAgain : null
    )

    expect(reporter.processIncarnation()).toBeNull()
  })

  it('lets a worker ask --to the terminal now in its coordinator pane after an in-place restart, and no other', async () => {
    setupRuntime()
    setupLocalWorker(REMINTED_HANDLE)
    // The coordinator's pane restarted in place: its process got a new handle, the Run keeps the old one.
    const restartedCoordinator = 'term_coord-reissued-after-restart'
    let storedHandlePane: string | null = null
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_coord'
        ? storedHandlePane
        : handle === restartedCoordinator
          ? harness.coordinatorPaneKey
          : handle === REMINTED_HANDLE
            ? WORKER_PANE
            : null
    )
    vi.mocked(runtime.parts.records.getTerminalHandleForPaneKey).mockImplementation((paneKey) =>
      paneKey === harness.coordinatorPaneKey
        ? restartedCoordinator
        : paneKey === WORKER_PANE
          ? REMINTED_HANDLE
          : null
    )
    const ask = (to: string) =>
      harness.call(
        'orchestration.ask',
        { from: REMINTED_HANDLE, to, question: 'Proceed?', wait: false },
        ctx
      )

    await expect(ask(restartedCoordinator)).resolves.toMatchObject({
      messageId: expect.any(String)
    })
    await expect(ask('term_some-other-terminal')).rejects.toMatchObject({
      code: 'dispatch_run_mismatch'
    })
    // A stored handle that is live in another pane stays the coordinator: its old pane's terminal is refused.
    storedHandlePane = OTHER_PANE
    await expect(ask(restartedCoordinator)).rejects.toMatchObject({
      code: 'dispatch_run_mismatch'
    })
  })
})
