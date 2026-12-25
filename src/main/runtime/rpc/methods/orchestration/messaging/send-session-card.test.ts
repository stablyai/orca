import { afterEach, expect, it, vi } from 'vitest'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { projectStructuredAgentSessionMessages } from '../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { readTestHostJournal } from '../../../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { readInboxReply } from '../../../../orchestration/db/messages/inbox-reply-read'
import { readSentSessionRequestPublication } from '../../../../orchestration/db/mutation-receipts/mutation-receipt-store'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const harness = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  harness.cleanup()
  vi.restoreAllMocks()
})

it('keeps one passive sender row per accepted question or handoff across replay and restart', async () => {
  const chat = (rig = await createQueuedMessageTestRig({ supportsTurnInterrupt: false }))
  const recipient = 'session-beta'
  await expect(
    chat.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId: recipient,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        providerHandle: { kind: 'codex', threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f61' }
      })
    )
  ).resolves.toMatchObject({ ok: true })
  setStructuredAgentSessionHost(chat.host)
  const { db, runtime } = harness.setup(false)
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
  const from = `orca_session_id:${HOST_TEST_SESSION}`
  const to = `orca_session_id:${recipient}`
  const send = (requestId: string, params: Record<string, unknown>) =>
    dispatcher.dispatch({
      id: requestId,
      authToken: 'test-token',
      method: 'orchestration.send',
      params,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: requestId,
      orchestrationCompatibilityEvidence: { agentSessionId: HOST_TEST_SESSION }
    })
  const question = {
    from,
    to,
    subject: 'Review the parser',
    body: 'Please review my changes.',
    type: 'question'
  }

  const receipt = await send('parser_question', question)
  expect(receipt).toMatchObject({
    ok: true,
    result: { message: { from_handle: from, to_handle: to } }
  })
  expect(readInboxReply(db, { limit: 10 }).messages).toMatchObject([
    { subject: 'Review the parser' }
  ])

  const before = await readTestHostJournal(chat.host, HOST_TEST_SESSION)
  expect(before.items).toMatchObject([
    {
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      body: {
        kind: 'status',
        sentSessionRequest: { purpose: 'question', subject: 'Review the parser' }
      }
    }
  ])
  await expect(
    send('parser_status', { ...question, subject: 'Parser status', type: 'status' })
  ).resolves.toMatchObject({ ok: true })
  const run = db.createRun({
    objective: 'Parser review',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: parseOrcaSessionAddress(to)
  })
  const task = db.createTask({ runId: run.id, spec: 'Finish the parser' })
  createRootDispatch(db, task.id, from)
  const handoff = {
    from,
    run: run.id,
    subject: 'Finish the parser',
    body: 'Please finish my changes.',
    type: 'handoff'
  }
  const journalOffline = vi
    .spyOn(chat.host, 'appendAgentStart')
    .mockRejectedValueOnce(new Error('Journal temporarily unavailable'))
  const handoffReceipt = await send('parser_handoff', handoff)
  expect(handoffReceipt).toMatchObject({
    ok: true,
    result: { message: { to_handle: `run:${run.id}` } }
  })
  expect(handoffReceipt).not.toHaveProperty('result.__orcaReplayNudge')
  const receiptKey = {
    callerFingerprint: db.getLocalMutationCallerFingerprint()!,
    requestId: 'parser_handoff'
  }
  const retryable = db.getMutationReceipt(receiptKey.callerFingerprint, receiptKey.requestId)
  expect(JSON.parse(retryable?.receipt ?? '{}').__orcaReplayNudge).toEqual({
    kind: 'messages',
    targets: [{ to: `run:${run.id}`, type: 'handoff' }]
  })
  expect(readSentSessionRequestPublication(db, receiptKey)).toMatchObject({
    publication: expect.any(String),
    mailNudged: true
  })
  expect((await readTestHostJournal(chat.host, HOST_TEST_SESSION)).items).toHaveLength(1)
  journalOffline.mockRestore()

  await chat.restartHostProcess()
  setStructuredAgentSessionHost(chat.host)
  const replayOffline = vi
    .spyOn(chat.host, 'appendAgentStart')
    .mockRejectedValueOnce(new Error('Journal temporarily unavailable'))
  const redelivery = vi.spyOn(runtime, 'notifyMessageArrived')
  await expect(send('parser_handoff', handoff)).resolves.toMatchObject({ ok: true })
  expect(redelivery).not.toHaveBeenCalled()
  redelivery.mockRestore()
  expect((await readTestHostJournal(chat.host, HOST_TEST_SESSION)).items).toHaveLength(1)
  replayOffline.mockRestore()
  for (const [requestId, input] of [
    ['parser_question', question],
    ['parser_handoff', handoff],
    ['parser_handoff', handoff]
  ] as const) {
    const replayed = await send(requestId, input)
    expect(replayed).toMatchObject({
      ok: true,
      result: { mutation: { requestId, replayed: true } }
    })
    expect(replayed).not.toHaveProperty('result.__orcaReplayNudge')
  }
  expect(readInboxReply(db, { limit: 10 }).messages).toHaveLength(3)
  const handoffSaved = db.getMutationReceipt(
    db.getLocalMutationCallerFingerprint()!,
    'parser_handoff'
  )
  expect(JSON.parse(handoffSaved?.receipt ?? 'null')).not.toHaveProperty('__orcaReplayNudge')
  expect(readSentSessionRequestPublication(db, receiptKey)).toBeUndefined()

  const after = await readTestHostJournal(chat.host, HOST_TEST_SESSION)
  expect(after.items).toHaveLength(2)
  expect(after.items[0]?.itemId).toBe(before.items[0]?.itemId)
  expect(after.submissions).toHaveLength(0)
  expect(projectStructuredAgentSessionMessages(after.items, [], after.submissions)).toMatchObject([
    {
      role: 'system',
      blocks: [
        {
          text: expect.stringMatching(/^Asked .+ · Review the parser$/),
          sentSessionRequest: { purpose: 'question', subject: 'Review the parser' }
        }
      ]
    },
    {
      role: 'system',
      blocks: [
        {
          text: expect.stringMatching(/^Handed to .+ · Finish the parser$/),
          sentSessionRequest: { purpose: 'handoff', subject: 'Finish the parser' }
        }
      ]
    }
  ])

  const reviewRun = db.createRun({
    objective: 'Review the parser again',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: parseOrcaSessionAddress(from)
  })
  const reviewTask = db.createTask({ runId: reviewRun.id, spec: 'Review' })
  const reviewDispatch = createRootDispatch(db, reviewTask.id, to)
  const capture = chat.host.captureAgentStartDestination.bind(chat.host)
  const captureDestination = vi
    .spyOn(chat.host, 'captureAgentStartDestination')
    .mockImplementationOnce(async (session) => {
      const destination = await capture(session)
      db.completeDispatch(reviewDispatch.id)
      return destination
    })
  await expect(
    send('parser_settled_dispatch', { ...question, to: `dispatch:${reviewDispatch.id}` })
  ).resolves.toMatchObject({ ok: false, error: { code: 'dispatch_inactive' } })
  expect(readInboxReply(db, { limit: 10 }).messages).toHaveLength(3)

  const { dispatch: followUp } = db.createStartingWorkerDispatch({
    taskRunId: reviewRun.id,
    taskSpec: 'Continue the review',
    followUpOf: reviewDispatch.id,
    startOptions: {},
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: followUp.id,
    handle: to,
    paneKey: null,
    processIncarnation: null,
    worktreeId: 'test-workspace',
    effects: [],
    setupState: 'not_applicable'
  })
  db.markWorkerDispatchReady(followUp.id)
  captureDestination.mockRejectedValueOnce(new Error('Epoch reader temporarily unavailable'))
  await expect(
    send('parser_follow_up', {
      ...question,
      subject: 'Continue the review',
      to: `dispatch:${reviewDispatch.id}`
    })
  ).resolves.toMatchObject({
    ok: true,
    result: {
      message: { to_handle: `run:${run.id}` },
      warnings: [{ code: 'recipient_run_bound_redirect', recipient: `dispatch:${followUp.id}` }]
    }
  })
  const continued = await readTestHostJournal(chat.host, HOST_TEST_SESSION)
  expect(continued.items.slice(after.items.length)).toMatchObject([
    { body: { kind: 'status', sentSessionRequest: { subject: 'Continue the review' } } }
  ])

  const waiting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const append = chat.host.appendAgentStart.bind(chat.host)
  const appendFailure = new Error('Journal temporarily unavailable')
  vi.spyOn(chat.host, 'appendAgentStart')
    .mockRejectedValueOnce(appendFailure)
    .mockImplementationOnce(async (...args) => {
      waiting.resolve()
      await release.promise
      return append(...args)
    })
    .mockRejectedValueOnce(appendFailure)
  const reused = { ...receiptKey, requestId: 'reused_receipt' }
  await expect(send(reused.requestId, question)).resolves.toMatchObject({ ok: true })
  const firstMail = JSON.parse(readSentSessionRequestPublication(db, reused)!.publication).messageId
  const stale = send(reused.requestId, question)
  await waiting.promise
  let replacementMail: unknown
  try {
    db.db
      .prepare(
        `UPDATE mutation_receipts SET updated_at = '2000-01-01'
         WHERE caller_fingerprint = ? AND request_id = ?`
      )
      .run(reused.callerFingerprint, reused.requestId)
    await expect(send('prunes_receipts', { ...question, type: 'status' })).resolves.toMatchObject({
      ok: true
    })
    expect(readSentSessionRequestPublication(db, reused)).toBeUndefined()
    await expect(send(reused.requestId, question)).resolves.toMatchObject({ ok: true })
    replacementMail = JSON.parse(
      readSentSessionRequestPublication(db, reused)!.publication
    ).messageId
    expect(replacementMail).not.toBe(firstMail)
  } finally {
    release.resolve()
    await stale
  }
  expect(JSON.parse(readSentSessionRequestPublication(db, reused)!.publication).messageId).toBe(
    replacementMail
  )
  await expect(send(reused.requestId, question)).resolves.toMatchObject({
    ok: true,
    result: { message: { id: replacementMail } }
  })
  expect(readSentSessionRequestPublication(db, reused)).toBeUndefined()

  for (const interrupt of [false, true]) {
    await chat.restartHostProcess()
    setStructuredAgentSessionHost(chat.host)
    expect(chat.host.hasSession(HOST_TEST_SESSION)).toBe(false)
    const capture = vi.spyOn(chat.host, 'captureAgentStartDestination')
    const publish = vi.spyOn(chat.host, 'appendAgentStart').mockRejectedValueOnce(appendFailure)
    const request = interrupt ? 'fallback_question' : 'plain_question'
    const input = {
      ...question,
      to: `dispatch:${followUp.id}`,
      subject: request,
      ...(interrupt ? { interrupt: true } : {})
    }
    const key = { ...receiptKey, requestId: request }
    const result = {
      message: { id: expect.any(String), to_handle: `run:${run.id}` },
      ...(interrupt ? { interrupt: 'not available for this agent (delivered as normal mail)' } : {})
    }
    await expect(send(request, input)).resolves.toMatchObject({ ok: true, result })
    expect(readSentSessionRequestPublication(db, key)).toMatchObject({ mailNudged: true })
    expect(chat.host.hasSession(HOST_TEST_SESSION)).toBe(false)
    await expect(send(request, input)).resolves.toMatchObject({
      ok: true,
      result: { ...result, mutation: { requestId: request, replayed: true } }
    })
    expect(capture).toHaveBeenCalledExactlyOnceWith(HOST_TEST_SESSION)
    expect(publish).toHaveBeenCalledTimes(2)
    expect(readSentSessionRequestPublication(db, key)).toBeUndefined()
    expect(
      readInboxReply(db, { limit: 10 }).messages.filter((message) => message.subject === request)
    ).toHaveLength(1)
    const journal = await readTestHostJournal(chat.host, HOST_TEST_SESSION)
    expect(journal.items.at(-1)?.body).toMatchObject({
      sentSessionRequest: { purpose: 'question', subject: request }
    })
  }
})
