import { afterEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { digestAntigravityText } from './antigravity-transcript-prompt-digests'
import { matchAntigravityTranscript } from './antigravity-transcript-steers'
import {
  antigravityRewindIsConfirmed,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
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

function mkSyntheticJournalTurn(
  index: number,
  text: string,
  flags?: Partial<Pick<AntigravityJournalTurn, 'unansweredSteer' | 'unrecordedFailure'>> & {
    turnItemIds?: readonly string[]
  }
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
    turnItemIds: new Set(flags?.turnItemIds),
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

it('rewinds a trailing native turn after duplicate kept prompts and a preceding unrecorded failure', async () => {
  const sessionId = 'session-unrecorded-failure-duplicate-kept-trailing-rewind'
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
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-c',
    prompt: 'Rewound C',
    reply: 'C reply.',
    turnIndex: 5
  })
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
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-c',
    prompt: 'Rewound C',
    reply: 'C reply.',
    turnIndex: 5
  })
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

it('handles partial alignment, unconfirmed rewinds, post-rewind failures, and locked-prefix overflow', () => {
  const multiFail = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'F1', { unrecordedFailure: true, turnItemIds: ['turn-f1'] }),
      mkSyntheticJournalTurn(2, 'F2', { unrecordedFailure: true, turnItemIds: ['turn-f2'] }),
      mkSyntheticJournalTurn(3, 'B')
    ],
    [mkSyntheticTranscriptTurn(0, 'A')]
  )
  expect(multiFail.matchedPrefix).toBe(1)
  expect(multiFail.journalTurns.map((turn) => turn.userItemId)).toEqual(['orca:0', 'orca:3'])
  expect([...(multiFail.preservedTurnItemIds ?? [])].sort()).toEqual(['turn-f1', 'turn-f2'])

  const sharedPromptJournal = [
    mkSyntheticJournalTurn(0, 'A'),
    mkSyntheticJournalTurn(1, 'X', { unrecordedFailure: true, turnItemIds: ['turn-fx'] }),
    mkSyntheticJournalTurn(2, 'X'),
    mkSyntheticJournalTurn(3, 'Y')
  ]
  const sharedConfirmed = matchAntigravityTranscript(sharedPromptJournal, [
    mkSyntheticTranscriptTurn(0, 'A'),
    mkSyntheticTranscriptTurn(1, 'X')
  ])
  expect(sharedConfirmed.matchedPrefix).toBe(2)
  expect(sharedConfirmed.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:2',
    'orca:3'
  ])
  expect([...(sharedConfirmed.preservedTurnItemIds ?? [])]).toEqual(['turn-fx'])

  const sharedUnconfirmedTranscript = [
    mkSyntheticTranscriptTurn(0, 'A'),
    mkSyntheticTranscriptTurn(1, 'X'),
    mkSyntheticTranscriptTurn(2, 'Z'),
    mkSyntheticTranscriptTurn(3, 'Y')
  ]
  const sharedUnconfirmed = matchAntigravityTranscript(
    sharedPromptJournal,
    sharedUnconfirmedTranscript
  )
  expect(sharedUnconfirmed.matchedPrefix).toBe(2)
  expect(sharedUnconfirmed.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:1',
    'orca:2',
    'orca:3'
  ])
  expect(
    antigravityRewindIsConfirmed(
      sharedUnconfirmed.journalTurns,
      sharedUnconfirmedTranscript,
      sharedUnconfirmed.matchedPrefix
    )
  ).toBe(false)

  const postRewindFailure = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'B'),
      mkSyntheticJournalTurn(2, 'F', { unrecordedFailure: true, turnItemIds: ['turn-f'] }),
      mkSyntheticJournalTurn(3, 'C')
    ],
    [mkSyntheticTranscriptTurn(0, 'A')]
  )
  expect(postRewindFailure.matchedPrefix).toBe(1)
  expect(postRewindFailure.journalTurns[1]?.userItemId).toBe('orca:1')
  expect(postRewindFailure.preservedTurnItemIds).toBeUndefined()

  const lockedOverflowJournal: AntigravityJournalTurn[] = [mkSyntheticJournalTurn(0, 'A')]
  for (let i = 1; i <= 256; i++) {
    lockedOverflowJournal.push(
      mkSyntheticJournalTurn(i, `Retry ${i}`, {
        unrecordedFailure: true,
        turnItemIds: [`turn-f-${i}`]
      })
    )
  }
  lockedOverflowJournal.push(mkSyntheticJournalTurn(257, 'B'))
  const lockedOverflow = matchAntigravityTranscript(lockedOverflowJournal, [
    mkSyntheticTranscriptTurn(0, 'A')
  ])
  expect(lockedOverflow.alignmentBudgetExceeded).toBeUndefined()
  expect(lockedOverflow.matchedPrefix).toBe(1)
  expect(lockedOverflow.journalTurns.map((turn) => turn.userItemId)).toEqual(['orca:0', 'orca:257'])
  expect(lockedOverflow.preservedTurnItemIds?.size).toBe(256)

  const ambiguousOverflowJournal: AntigravityJournalTurn[] = []
  const ambiguousOverflowTranscript: AntigravityTranscriptTurn[] = []
  for (let i = 0; i < 256; i++) {
    ambiguousOverflowJournal.push(mkSyntheticJournalTurn(i, 'X', { unrecordedFailure: true }))
    ambiguousOverflowTranscript.push(mkSyntheticTranscriptTurn(i, 'X'))
  }
  ambiguousOverflowJournal.push(mkSyntheticJournalTurn(256, 'X'))
  const ambiguousOverflow = matchAntigravityTranscript(
    ambiguousOverflowJournal,
    ambiguousOverflowTranscript
  )
  expect(ambiguousOverflow.alignmentBudgetExceeded).toBe(true)

  const multiSkipUnconfirmedTranscript = [
    mkSyntheticTranscriptTurn(0, 'A'),
    mkSyntheticTranscriptTurn(1, 'B0'),
    mkSyntheticTranscriptTurn(2, 'B'),
    mkSyntheticTranscriptTurn(3, 'B'),
    mkSyntheticTranscriptTurn(4, 'C')
  ]
  const multiSkipUnconfirmed = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'F0', { unrecordedFailure: true, turnItemIds: ['turn-f0'] }),
      mkSyntheticJournalTurn(2, 'B0'),
      mkSyntheticJournalTurn(3, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(4, 'B'),
      mkSyntheticJournalTurn(5, 'C')
    ],
    multiSkipUnconfirmedTranscript
  )
  expect(multiSkipUnconfirmed.matchedPrefix).toBe(2)
  expect(multiSkipUnconfirmed.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:2',
    'orca:3',
    'orca:4',
    'orca:5'
  ])
  expect(
    antigravityRewindIsConfirmed(
      multiSkipUnconfirmed.journalTurns,
      multiSkipUnconfirmedTranscript,
      multiSkipUnconfirmed.matchedPrefix
    )
  ).toBe(false)

  const deletedBoundaryAlignedTranscript = [
    mkSyntheticTranscriptTurn(0, 'A'),
    mkSyntheticTranscriptTurn(1, 'B'),
    mkSyntheticTranscriptTurn(2, 'B'),
    mkSyntheticTranscriptTurn(3, 'Z'),
    mkSyntheticTranscriptTurn(4, 'C')
  ]
  const deletedBoundaryAligned = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'B'),
      mkSyntheticJournalTurn(3, 'B'),
      mkSyntheticJournalTurn(4, 'C'),
      mkSyntheticJournalTurn(5, 'D')
    ],
    deletedBoundaryAlignedTranscript
  )
  expect(deletedBoundaryAligned.matchedPrefix).toBe(1)
  expect(
    antigravityRewindIsConfirmed(
      deletedBoundaryAligned.journalTurns,
      deletedBoundaryAlignedTranscript,
      deletedBoundaryAligned.matchedPrefix
    )
  ).toBe(false)
})
