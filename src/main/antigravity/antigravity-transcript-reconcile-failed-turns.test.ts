import { afterEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalTurnScope } from '../../shared/agent-session/journal/agent-session-journal-turn-scope'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { digestAntigravityText } from './antigravity-transcript-prompt-digests'
import { matchAntigravityTranscript } from './antigravity-transcript-steers'
import type {
  AntigravityJournalTurn,
  AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'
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
  text: string,
  turnScope: AgentJournalTurnScope = AGENT_JOURNAL_THREAD_SCOPE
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
    turnScope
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

it('preserves an unrecorded failed native turn across at-rest reconciliation and aligns a subsequent retry', async () => {
  const sessionId = 'session-unrecorded-failed-turn-retry'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-failed',
    'Long prompt that failed before agy recorded it',
    'failed to construct executor: plan model not specified',
    2
  )
  const cursorAfterFail = live.cursor()
  await live.close()

  await harness.writeTranscript(
    [agyUserLine(0, 'Check health', 1), agyReplyLine(1, 'Healthy.', 2)],
    10
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorAfterFail)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Long prompt that failed before agy recorded it',
    'turn:failure',
    'status:failed to construct executor: plan model not specified'
  ])
  await reopened.journal.close()

  const retried = await harness.openForWrite()
  await seedCompletedNativeTurn(retried, {
    sessionId,
    clientMessageId: 'msg-retry',
    prompt: 'Long prompt that failed before agy recorded it',
    reply: 'Recovered reply.',
    turnIndex: 3
  })
  const cursorAfterRetry = retried.cursor()
  await retried.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check health', 1),
      agyReplyLine(1, 'Healthy.', 2),
      agyUserLine(2, 'Long prompt that failed before agy recorded it', 20),
      agyReplyLine(3, 'Recovered reply.', 21)
    ],
    20
  )

  const reopenedAfterRetry = await harness.openAtRest()
  expect(reopenedAfterRetry.journal.cursor()).toEqual(cursorAfterRetry)
  expect(summarizeConversation(await harness.readItems(reopenedAfterRetry.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Long prompt that failed before agy recorded it',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Long prompt that failed before agy recorded it',
    'turn:success',
    'assistant:Recovered reply.'
  ])
})

it('preserves an accepted submission whose provider exited before opening a turn lifecycle row', async () => {
  const sessionId = 'session-unrecorded-early-exit-no-turn'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedAcceptedUserSubmission(
    live,
    sessionId,
    'msg-early-exit',
    'Prompt lost to early provider exit'
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:provider-exited:msg-early-exit`
    },
    { kind: 'status', tone: 'error', text: 'Antigravity exited before starting the turn' },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript(
    [agyUserLine(0, 'Check health', 1), agyReplyLine(1, 'Healthy.', 2)],
    10
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Prompt lost to early provider exit',
    'status:Antigravity exited before starting the turn'
  ])
})

it('does not turn an unconfirmed rewind into deletion of a later native turn after an unrecorded failure', async () => {
  const sessionId = 'session-unrecorded-failure-unconfirmed-rewind'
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
    clientMessageId: 'msg-final',
    prompt: 'Final step',
    reply: 'Final done.',
    turnIndex: 3
  })
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check health', 1),
      agyReplyLine(1, 'Healthy.', 2),
      agyUserLine(2, 'Rewritten prompt', 10),
      agyReplyLine(3, 'Rewritten reply.', 11),
      agyUserLine(4, 'Final step', 20),
      agyReplyLine(5, 'Final done.', 21)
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
    'user:Final step',
    'turn:success',
    'assistant:Final done.'
  ])
})

it('preserves a successful retry after multiple intervening unrecorded failed turns', async () => {
  const sessionId = 'session-multiple-unrecorded-failures-retry'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-fail-1',
    'Deploy release',
    'failed to construct executor: plan model not specified',
    2
  )
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-fail-2',
    'Check deploy logs',
    'unknown model key MODEL_PLACEHOLDER_M427: model not found',
    3
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-retry',
    prompt: 'Deploy release',
    reply: 'Deployed.',
    turnIndex: 4
  })
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check health', 1),
      agyReplyLine(1, 'Healthy.', 2),
      agyUserLine(2, 'Deploy release', 20),
      agyReplyLine(3, 'Deployed.', 21)
    ],
    20
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Deploy release',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Check deploy logs',
    'turn:failure',
    'status:unknown model key MODEL_PLACEHOLDER_M427: model not found',
    'user:Deploy release',
    'turn:success',
    'assistant:Deployed.'
  ])
})

it('preserves a later native turn when only one of two intervening failed turns was recorded', async () => {
  const sessionId = 'session-partial-recorded-intervening-failures'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-fail-x',
    'Recorded failed request',
    'model timed out after reading input',
    2
  )
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-fail-y',
    'Unrecorded failed request',
    'failed to construct executor: plan model not specified',
    3
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-b',
    prompt: 'Final check',
    reply: 'All green.',
    turnIndex: 4
  })
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check health', 1),
      agyReplyLine(1, 'Healthy.', 2),
      agyUserLine(2, 'Recorded failed request', 10),
      agyUserLine(3, 'Final check', 20),
      agyReplyLine(4, 'All green.', 21)
    ],
    20
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Recorded failed request',
    'turn:failure',
    'status:model timed out after reading input',
    'user:Unrecorded failed request',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Final check',
    'turn:success',
    'assistant:All green.'
  ])
})

it('consumes a recorded failed prompt before a matching successful retry without duplicate import', async () => {
  const sessionId = 'session-recorded-failed-plus-matching-retry'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-fail-1',
    'Deploy release',
    'model timed out after reading input',
    2
  )
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-fail-2',
    'Deploy release',
    'failed to construct executor: plan model not specified',
    3
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-retry',
    prompt: 'Deploy release',
    reply: 'Deployed.',
    turnIndex: 4
  })
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check health', 1),
      agyReplyLine(1, 'Healthy.', 2),
      agyUserLine(2, 'Deploy release', 10),
      agyUserLine(3, 'Deploy release', 20),
      agyReplyLine(4, 'Deployed.', 21)
    ],
    20
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Deploy release',
    'turn:failure',
    'status:model timed out after reading input',
    'user:Deploy release',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Deploy release',
    'turn:success',
    'assistant:Deployed.'
  ])
})

it('preserves an unrecorded failure alongside a later recorded unanswered steer without duplicate import', async () => {
  const sessionId = 'session-unrecorded-failure-plus-recorded-steer'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  await seedUnrecordedFailedTurn(
    live,
    sessionId,
    'msg-fail',
    'Old attempt',
    'failed to construct executor: plan model not specified',
    2
  )
  const bTurn = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-b',
    prompt: 'Final step',
    reply: 'Final done.',
    turnIndex: 3
  })
  await seedAcceptedUserSubmission(live, sessionId, 'msg-steer', 'Clarify output', {
    kind: 'turn',
    turnItemId: bTurn.turnItem.itemId
  })
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check health', 1),
      agyReplyLine(1, 'Healthy.', 2),
      agyUserLine(2, 'Final step', 20),
      agyReplyLine(3, 'Final done.', 21),
      agyUserLine(4, 'Clarify output', 25)
    ],
    25
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'assistant:Healthy.',
    'user:Old attempt',
    'turn:failure',
    'status:failed to construct executor: plan model not specified',
    'user:Final step',
    'turn:success',
    'assistant:Final done.',
    'user:Clarify output'
  ])
})

it('cools down without deleting a later native turn when optional alignment exceeds the DP cell budget', async () => {
  const sessionId = 'session-unrecorded-failure-dp-budget-overflow'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedHealthCheckTurn(live, sessionId)
  for (let index = 0; index < 256; index++) {
    const clientMessageId = `msg-fail-${index}`
    const userItem = await live.appendItem(
      { provider: 'orca', clientMessageId },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Retry me' }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const turnKey = `p:${PROVIDER_SESSION_ID}:prompt:${clientMessageId}`
    await live.appendItem(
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
        startedAt: NOW + (index + 2) * 1000,
        completedAt: NOW + (index + 2) * 1000 + 100,
        userItemId: userItem.itemId
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-final',
    prompt: 'Final step',
    reply: 'Final done.',
    turnIndex: 260
  })
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check health', 1),
      agyReplyLine(1, 'Healthy.', 2),
      agyUserLine(2, 'Final step', 270),
      agyReplyLine(3, 'Final done.', 271)
    ],
    270
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  const summary = summarizeConversation(await harness.readItems(reopened.journal))
  expect(summary.slice(-5)).toEqual([
    'user:Retry me',
    'turn:failure',
    'user:Final step',
    'turn:success',
    'assistant:Final done.'
  ])
})

function mkSyntheticJournalTurn(
  index: number,
  text: string,
  flags?: Partial<Pick<AntigravityJournalTurn, 'unansweredSteer' | 'unrecordedFailure'>>
): AntigravityJournalTurn {
  return {
    userItemId: `orca:${index}`,
    userTextDigest: digestAntigravityText(text),
    userTextLength: text.length,
    agyRecordedPrompt: null,
    userTextEmpty: false,
    hasNonText: false,
    importedOnly: false,
    hasAssistText: false,
    assistTextDigest: null,
    startPosition: { sequence: index },
    endPosition: { sequence: index },
    turnItemIds: new Set(),
    unansweredSteer: flags?.unansweredSteer === true,
    unrecordedFailure: flags?.unrecordedFailure === true
  }
}

function mkSyntheticTranscriptTurn(index: number, text: string): AntigravityTranscriptTurn {
  return {
    user: {
      recordId: `step:${index}`,
      role: 'user',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
      bodyDigest: digestAntigravityText(text),
      fullText: text,
      boundedText: text
    },
    assistants: [],
    hasAssistText: false,
    fullAssistDigest: null,
    boundedAssistDigest: null
  }
}

it('aligns a trailing unrecorded failure after a long matched prefix containing recorded steers without hitting cooldown', () => {
  const prefixCount = 63 + 944
  const journalTurns: AntigravityJournalTurn[] = []
  const transcriptTurns: AntigravityTranscriptTurn[] = []
  for (let i = 0; i < prefixCount; i++) {
    const text = i < 63 ? `Steer ${i}` : `Turn ${i}`
    journalTurns.push(mkSyntheticJournalTurn(i, text, { unansweredSteer: i < 63 }))
    transcriptTurns.push(mkSyntheticTranscriptTurn(i, text))
  }
  journalTurns.push(
    mkSyntheticJournalTurn(prefixCount, 'Transient failure', { unrecordedFailure: true })
  )
  journalTurns.push(mkSyntheticJournalTurn(prefixCount + 1, 'Final step'))
  transcriptTurns.push(mkSyntheticTranscriptTurn(prefixCount, 'Final step'))

  const result = matchAntigravityTranscript(journalTurns, transcriptTurns)

  expect(result.alignmentBudgetExceeded).toBeUndefined()
  expect(result.matchedPrefix).toBe(prefixCount + 1)
  expect(result.journalTurns).toHaveLength(prefixCount + 1)
  expect(result.journalTurns.at(-1)?.userItemId).toBe(`orca:${prefixCount + 1}`)
})

it('cools down instead of trimming an unrecorded-failure tail when budget overflow leaves unconsumed transcript turns', () => {
  const mkOverflowCase = (tailTurn: AntigravityJournalTurn, tailText: string) => {
    const journalTurns: AntigravityJournalTurn[] = [mkSyntheticJournalTurn(0, 'A')]
    for (let i = 1; i <= 255; i++) {
      journalTurns.push(mkSyntheticJournalTurn(i, 'Retry X', { unrecordedFailure: true }))
    }
    journalTurns.push(tailTurn)
    const transcriptTurns = [
      mkSyntheticTranscriptTurn(0, 'A'),
      mkSyntheticTranscriptTurn(1, tailText)
    ]
    return matchAntigravityTranscript(journalTurns, transcriptTurns)
  }

  const failedTailResult = mkOverflowCase(
    mkSyntheticJournalTurn(256, 'Recorded Y', { unrecordedFailure: true }),
    'Recorded Y'
  )
  expect(failedTailResult.alignmentBudgetExceeded).toBe(true)

  const steerTailResult = mkOverflowCase(
    mkSyntheticJournalTurn(256, 'Recorded steer S', { unansweredSteer: true }),
    'Recorded steer S'
  )
  expect(steerTailResult.alignmentBudgetExceeded).toBe(true)

  const allUnrecordedJournal: AntigravityJournalTurn[] = [mkSyntheticJournalTurn(0, 'A')]
  for (let i = 1; i <= 256; i++) {
    allUnrecordedJournal.push(mkSyntheticJournalTurn(i, 'Retry X', { unrecordedFailure: true }))
  }
  const fullyConsumedResult = matchAntigravityTranscript(allUnrecordedJournal, [
    mkSyntheticTranscriptTurn(0, 'A')
  ])
  expect(fullyConsumedResult.alignmentBudgetExceeded).toBeUndefined()
  expect(fullyConsumedResult.matchedPrefix).toBe(1)
  expect(fullyConsumedResult.journalTurns).toHaveLength(1)
})
