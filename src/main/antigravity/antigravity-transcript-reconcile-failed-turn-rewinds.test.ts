import { afterEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness as setupHarness,
  TEST_NOW as NOW,
  TEST_PROVIDER_SESSION_ID as PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'

const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString()
const agyUserLine = (stepIndex: number, text: string, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: at(seconds),
    content: `<USER_REQUEST>${text}</USER_REQUEST>`
  })
const agyReplyLine = (stepIndex: number, text: string, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: at(seconds),
    model: 'gemini-4-neon-high',
    content: text
  })

afterEach(cleanupAntigravityReconcileHarnesses)

type ReconcileLive = Awaited<ReturnType<Awaited<ReturnType<typeof setupHarness>>['openForWrite']>>

function summarizeConversation(items: readonly AgentJournalRenderItem[]) {
  return items.map((item) => {
    if (item.body.kind === 'message') {
      const text = item.body.blocks
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('\n')
      return `${item.body.role}:${text}`
    }
    if (item.body.kind === 'status') {
      return `status:${item.body.presentation ?? item.body.text}`
    }
    return `${item.body.kind}:${item.body.kind === 'turn' ? (item.body.outcome ?? '') : ''}`
  })
}

async function seedHealthCheckTurn(live: ReconcileLive, sessionId: string): Promise<void> {
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Check health',
    reply: 'Healthy.',
    turnIndex: 1
  })
}

async function seedAcceptedUserSubmission(
  live: ReconcileLive,
  sessionId: string,
  clientMessageId: string,
  text: string
): Promise<string> {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  }
  await live.appendSubmission({
    clientMessageId,
    body,
    payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, body),
    fence: 1,
    origin: 'client',
    source: { kind: 'user' },
    handoverRecorded: true
  })
  await live.resolveDispatch({
    clientMessageId,
    fence: 1,
    state: 'pending',
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  })
  await live.settleLateDispatch({
    clientMessageId,
    fence: 1,
    state: 'accepted',
    providerIdentity: { provider: 'orca', clientMessageId }
  })
  return agentJournalItemKey({ provider: 'orca', clientMessageId })
}

async function seedUnrecordedFailedTurn(
  live: ReconcileLive,
  sessionId: string,
  clientMessageId: string,
  prompt: string,
  errorText: string,
  turnIndex: number
): Promise<void> {
  const userItemId = await seedAcceptedUserSubmission(live, sessionId, clientMessageId, prompt)
  const turnKey = `p:${PROVIDER_SESSION_ID}:prompt:${clientMessageId}`
  const turnItem = await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `turn-lifecycle:${turnKey}`
    },
    {
      kind: 'turn',
      turnId: turnKey,
      state: 'completed',
      outcome: 'failure',
      startedAt: NOW + turnIndex * 1000,
      completedAt: NOW + turnIndex * 1000 + 100,
      userItemId
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:turn-failure:${clientMessageId}`
    },
    { kind: 'status', tone: 'error', text: errorText },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: turnItem.itemId } }
  )
}

it('preserves an unrecorded failed turn before a rewound native turn when transcript is shorter', async () => {
  const sessionId = 'session-unrecorded-failure-before-rewound-turn'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-failed',
    'Failed prompt',
    'failed to construct executor: plan model not specified',
    2
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-rewound',
    prompt: 'Rewound turn',
    reply: 'Rewound reply.',
    turnIndex: 3
  })
  await live.close()

  const transcriptLines = [agyUserLine(0, 'Check health', 1), agyReplyLine(1, 'Healthy.', 2)]
  await harness.writeTranscript(transcriptLines, 20)

  const reopened = await harness.openAtRest()
  const cursorAfterReconcile = reopened.journal.cursor()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Failed prompt',
    'turn:failure',
    'status:failed to construct executor: plan model not specified'
  ])

  await harness.writeTranscript(transcriptLines, 30)
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorAfterReconcile)
})

it('preserves an unrecorded failed turn and kept native turn while rewinding only a later turn', async () => {
  const sessionId = 'session-unrecorded-failure-before-kept-and-rewound'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-failed',
    'Failed prompt',
    'failed to construct executor: plan model not specified',
    2
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-kept',
    prompt: 'Kept turn',
    reply: 'Kept reply.',
    turnIndex: 3
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-rewound',
    prompt: 'Rewound turn',
    reply: 'Rewound reply.',
    turnIndex: 4
  })
  await live.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check health', 1),
      agyReplyLine(1, 'Healthy.', 2),
      agyUserLine(2, 'Kept turn', 3),
      agyReplyLine(3, 'Kept reply.', 4)
    ],
    20
  )

  const reopened = await harness.openAtRest()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Failed prompt',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Kept turn',
    'turn:success',
    'assistant:Kept reply.'
  ])
})

it('preserves an unrecorded failed turn when a later rewound turn is replaced externally', async () => {
  const sessionId = 'session-unrecorded-failure-before-replaced-turn'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-failed',
    'Failed prompt',
    'failed to construct executor: plan model not specified',
    2
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-rewound',
    prompt: 'Rewound turn',
    reply: 'Rewound reply.',
    turnIndex: 3
  })
  await live.close()

  const transcriptLines = [
    agyUserLine(0, 'Check health', 1),
    agyReplyLine(1, 'Healthy.', 2),
    agyUserLine(2, 'External turn', 20),
    agyReplyLine(3, 'External reply.', 21)
  ]
  await harness.writeTranscript(transcriptLines, 20)

  const reopened = await harness.openAtRest()
  const cursorAfterReconcile = reopened.journal.cursor()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Failed prompt',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'status:continued-outside',
    'user:External turn',
    'turn:',
    'assistant:External reply.'
  ])

  await harness.writeTranscript(transcriptLines, 30)
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorAfterReconcile)
})

it('preserves unconfirmed-rewind protection when skipping an unrecorded failure would align into duplicate prompts', async () => {
  const sessionId = 'session-unrecorded-failure-unconfirmed-duplicate-prompt'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-failed',
    'Old prompt',
    'failed to construct executor: plan model not specified',
    2
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-b',
    prompt: 'Kept B',
    reply: 'B reply.',
    turnIndex: 3
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-c',
    prompt: 'Kept C',
    reply: 'C reply.',
    turnIndex: 4
  })
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check health', 1),
      agyReplyLine(1, 'Healthy.', 2),
      agyUserLine(2, 'Kept B', 10),
      agyReplyLine(3, 'Rewritten reply.', 11),
      agyUserLine(4, 'Kept B', 12),
      agyReplyLine(5, 'B reply.', 13),
      agyUserLine(6, 'Kept C', 14),
      agyReplyLine(7, 'C reply.', 15)
    ],
    20
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Old prompt',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Kept B',
    'turn:success',
    'assistant:B reply.',
    'user:Kept C',
    'turn:success',
    'assistant:C reply.'
  ])
})

async function seedDuplicateRepeatJournal(
  live: ReconcileLive,
  sessionId: string,
  includeRewoundC: boolean
): Promise<void> {
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-failed',
    'Old prompt',
    'failed to construct executor: plan model not specified',
    2
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-b1',
    prompt: 'Repeat B',
    reply: 'B1 reply.',
    turnIndex: 3
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-b2',
    prompt: 'Repeat B',
    reply: 'B2 reply.',
    turnIndex: 4
  })
  if (includeRewoundC) {
    await seedCompletedNativeTurn(live, {
      sessionId,
      clientMessageId: 'msg-c',
      prompt: 'Rewound C',
      reply: 'C reply.',
      turnIndex: 5
    })
  }
}

it('rewinds a trailing native turn after duplicate kept prompts and a preceding unrecorded failure', async () => {
  const sessionId = 'session-unrecorded-failure-duplicate-kept-trailing-rewind'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedDuplicateRepeatJournal(live, sessionId, true)
  await live.close()

  const transcriptLines = [
    agyUserLine(0, 'Check health', 1),
    agyReplyLine(1, 'Healthy.', 2),
    agyUserLine(2, 'Repeat B', 3),
    agyReplyLine(3, 'B1 reply.', 4),
    agyUserLine(4, 'Repeat B', 5),
    agyReplyLine(5, 'B2 reply.', 6)
  ]
  await harness.writeTranscript(transcriptLines, 20)

  const reopened = await harness.openAtRest()
  const cursorAfterReconcile = reopened.journal.cursor()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Old prompt',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Repeat B',
    'turn:success',
    'assistant:B1 reply.',
    'user:Repeat B',
    'turn:success',
    'assistant:B2 reply.'
  ])

  await harness.writeTranscript(transcriptLines, 30)
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorAfterReconcile)
})

it('replaces a trailing native turn externally after duplicate kept prompts and a preceding unrecorded failure', async () => {
  const sessionId = 'session-unrecorded-failure-duplicate-kept-external-replace'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedDuplicateRepeatJournal(live, sessionId, true)
  await live.close()

  const transcriptLines = [
    agyUserLine(0, 'Check health', 1),
    agyReplyLine(1, 'Healthy.', 2),
    agyUserLine(2, 'Repeat B', 3),
    agyReplyLine(3, 'B1 reply.', 4),
    agyUserLine(4, 'Repeat B', 5),
    agyReplyLine(5, 'B2 reply.', 6),
    agyUserLine(6, 'External Z', 20),
    agyReplyLine(7, 'Z reply.', 21)
  ]
  await harness.writeTranscript(transcriptLines, 20)

  const reopened = await harness.openAtRest()
  const cursorAfterReconcile = reopened.journal.cursor()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Old prompt',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Repeat B',
    'turn:success',
    'assistant:B1 reply.',
    'user:Repeat B',
    'turn:success',
    'assistant:B2 reply.',
    'status:continued-outside',
    'user:External Z',
    'turn:',
    'assistant:Z reply.'
  ])

  await harness.writeTranscript(transcriptLines, 30)
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorAfterReconcile)
})

it('guards against duplicate-prompt re-import when omitting an unrecorded failure precedes external history', async () => {
  const sessionId = 'session-unrecorded-failure-duplicate-prompt-reimport-guard'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-failed',
    'Old prompt',
    'failed to construct executor: plan model not specified',
    2
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-b',
    prompt: 'Repeat B',
    reply: 'B reply.',
    turnIndex: 3
  })
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check health', 1),
      agyReplyLine(1, 'Healthy.', 2),
      agyUserLine(2, 'Repeat B', 10),
      agyReplyLine(3, 'Other reply.', 11),
      agyUserLine(4, 'Repeat B', 12),
      agyReplyLine(5, 'B reply.', 13)
    ],
    20
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Old prompt',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Repeat B',
    'turn:success',
    'assistant:B reply.'
  ])
})

it('imports external continuation after duplicate kept prompts and an unrecorded failure', async () => {
  const sessionId = 'session-unrecorded-failure-duplicate-kept-external-continuation'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedDuplicateRepeatJournal(live, sessionId, false)
  await live.close()

  const transcriptLines = [
    agyUserLine(0, 'Check health', 1),
    agyReplyLine(1, 'Healthy.', 2),
    agyUserLine(2, 'Repeat B', 3),
    agyReplyLine(3, 'B1 reply.', 4),
    agyUserLine(4, 'Repeat B', 5),
    agyReplyLine(5, 'B2 reply.', 6),
    agyUserLine(6, 'External Z', 20),
    agyReplyLine(7, 'Z reply.', 21)
  ]
  await harness.writeTranscript(transcriptLines, 20)

  const reopened = await harness.openAtRest()
  const cursorAfterReconcile = reopened.journal.cursor()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Old prompt',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Repeat B',
    'turn:success',
    'assistant:B1 reply.',
    'user:Repeat B',
    'turn:success',
    'assistant:B2 reply.',
    'status:continued-outside',
    'user:External Z',
    'turn:',
    'assistant:Z reply.'
  ])

  await harness.writeTranscript(transcriptLines, 30)
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorAfterReconcile)
})

it('imports a positive-order same-prompt external continuation after an unrecorded failure', async () => {
  const sessionId = 'session-unrecorded-failure-positive-same-prompt-continuation'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-failed',
    'Old prompt',
    'failed to construct executor: plan model not specified',
    2
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-b',
    prompt: 'Repeat B',
    reply: 'B reply.',
    turnIndex: 3
  })
  await live.close()

  const transcriptLines = [
    agyUserLine(0, 'Check health', 1),
    agyReplyLine(1, 'Healthy.', 2),
    agyUserLine(2, 'Repeat B', 10),
    agyReplyLine(3, 'B reply.', 11),
    agyUserLine(4, 'Repeat B', 12),
    agyReplyLine(5, 'New external reply.', 13)
  ]
  await harness.writeTranscript(transcriptLines, 20)

  const reopened = await harness.openAtRest()
  const cursorAfterReconcile = reopened.journal.cursor()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Old prompt',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Repeat B',
    'turn:success',
    'assistant:B reply.',
    'status:continued-outside',
    'user:Repeat B',
    'turn:',
    'assistant:New external reply.'
  ])

  await harness.writeTranscript(transcriptLines, 30)
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorAfterReconcile)
})

it('replaces a later rewound turn with a positive-order same-prompt external continuation after an unrecorded failure', async () => {
  const sessionId = 'session-unrecorded-failure-positive-same-prompt-replace'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-failed',
    'Old prompt',
    'failed to construct executor: plan model not specified',
    2
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-b',
    prompt: 'Repeat B',
    reply: 'B reply.',
    turnIndex: 3
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-c',
    prompt: 'Rewound C',
    reply: 'C reply.',
    turnIndex: 4
  })
  await live.close()

  const transcriptLines = [
    agyUserLine(0, 'Check health', 1),
    agyReplyLine(1, 'Healthy.', 2),
    agyUserLine(2, 'Repeat B', 10),
    agyReplyLine(3, 'B reply.', 11),
    agyUserLine(4, 'Repeat B', 12),
    agyReplyLine(5, 'New external reply.', 13)
  ]
  await harness.writeTranscript(transcriptLines, 20)

  const reopened = await harness.openAtRest()
  const cursorAfterReconcile = reopened.journal.cursor()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Old prompt',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Repeat B',
    'turn:success',
    'assistant:B reply.',
    'status:continued-outside',
    'user:Repeat B',
    'turn:',
    'assistant:New external reply.'
  ])

  await harness.writeTranscript(transcriptLines, 30)
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorAfterReconcile)
})

it('rewinds a successful retry after an earlier persisted prompt-only failure', async () => {
  const sessionId = 'session-persisted-prompt-only-failure-rewound-retry'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-failed-retry',
    'Retry',
    'model timed out after reading input',
    2
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-success-retry',
    prompt: 'Retry',
    reply: 'Success reply.',
    turnIndex: 3
  })
  await live.close()

  const transcriptLines = [
    agyUserLine(0, 'Check health', 1),
    agyReplyLine(1, 'Healthy.', 2),
    agyUserLine(2, 'Retry', 10)
  ]
  await harness.writeTranscript(transcriptLines, 20)

  const reopened = await harness.openAtRest()
  const cursorAfterReconcile = reopened.journal.cursor()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Retry',
    'turn:failure',
    'status:model timed out after reading input'
  ])

  await harness.writeTranscript(transcriptLines, 30)
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorAfterReconcile)
})

it('imports a completed external reply whose prompt matches an unrecorded local failure', async () => {
  const sessionId = 'session-unrecorded-failure-swallows-external-reply'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-fail-1',
    'Fail1',
    'failed to construct executor: plan model not specified',
    2
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-succ',
    prompt: 'Succ',
    reply: 'Succ reply.',
    turnIndex: 3
  })
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-fail-2',
    'Fail2',
    'failed to construct executor: plan model not specified',
    4
  )
  await live.close()

  const transcriptLines = [
    agyUserLine(0, 'Check health', 1),
    agyReplyLine(1, 'Healthy.', 2),
    agyUserLine(2, 'Succ', 3),
    agyReplyLine(3, 'Succ reply.', 4),
    agyUserLine(4, 'Fail2', 20),
    agyReplyLine(5, 'Ext Fail2 reply.', 21)
  ]
  await harness.writeTranscript(transcriptLines, 20)

  const reopened = await harness.openAtRest()
  const cursorAfterReconcile = reopened.journal.cursor()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Fail1',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Succ',
    'turn:success',
    'assistant:Succ reply.',
    'user:Fail2',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'status:continued-outside',
    'user:Fail2',
    'turn:',
    'assistant:Ext Fail2 reply.'
  ])

  await harness.writeTranscript(transcriptLines, 30)
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorAfterReconcile)
})
