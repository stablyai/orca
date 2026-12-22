import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AgentJournalItemIdentity } from '../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '../../shared/agent-session/journal/agent-session-journal-turn-scope'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalNotAnswered
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { journalDomainDatabasePath } from '../native-chat/agent-session-journal/database/journal-host-database'
import Database from '../sqlite/sync-database'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCancelledNativeTurn,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness as setupHarness,
  TEST_NOW as NOW,
  TEST_PROVIDER_SESSION_ID as PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'

afterEach(cleanupAntigravityReconcileHarnesses)

const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString()
const agyLine = (
  step: number,
  type: 'USER_INPUT' | 'PLANNER_RESPONSE',
  text: string,
  seconds = step
) =>
  JSON.stringify({
    step_index: step,
    source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : 'MODEL',
    type,
    status: 'DONE',
    created_at: at(seconds),
    content: type === 'USER_INPUT' ? `<USER_REQUEST>${text}</USER_REQUEST>` : text
  })
/** agy's record: each message a step, then one reply to all the messages before it. */
const agyTranscript = (...steps: string[]) =>
  steps.map((text, step) =>
    text.startsWith('> ')
      ? agyLine(step, 'PLANNER_RESPONSE', text.slice(2))
      : agyLine(step, 'USER_INPUT', text)
  )

type Live = Awaited<ReturnType<Awaited<ReturnType<typeof setupHarness>>['openForWrite']>>

const userMessage = (live: Live, id: string, text: string, turnScope: AgentJournalTurnScope) =>
  live.appendItem(
    { provider: 'orca', clientMessageId: id },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
    { fence: 1, turnScope }
  )

/** Messages the agent read together: one turn, opened by the first, the rest moved into it. */
async function seedReadTogether(
  live: Live,
  sessionId: string,
  messages: [string, string][],
  reply: string | null
): Promise<void> {
  const [[firstId, firstText], ...rest] = messages
  const opener = await userMessage(live, firstId!, firstText!, AGENT_JOURNAL_THREAD_SCOPE)
  const turnId = `p:${PROVIDER_SESSION_ID}:prompt:${firstId}`
  const turn = await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `turn-lifecycle:${turnId}`
    },
    {
      kind: 'turn',
      turnId,
      state: 'completed',
      outcome: reply === null ? 'cancellation' : 'success',
      startedAt: NOW + 2000,
      completedAt: NOW + 2500,
      userItemId: opener.itemId
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const scope = { kind: 'turn' as const, turnItemId: turn.itemId }
  for (const [id, text] of rest) {
    await userMessage(live, id, text, scope)
  }
  if (reply !== null) {
    await live.appendItem(
      {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId,
        recordId: `item:p:${PROVIDER_SESSION_ID}:reply:${firstId}`
      },
      {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: reply }]
      },
      { fence: 1, turnScope: scope }
    )
  }
}

async function messagesAfterReopen(
  harness: Awaited<ReturnType<typeof setupHarness>>,
  transcript: string[]
): Promise<string[]> {
  await harness.writeTranscript(transcript, 10)
  const opened = await harness.openAtRest()
  const items = await harness.readItems(opened.journal)
  await opened.journal.close()
  return items.flatMap((item) =>
    item.body.kind === 'message'
      ? [
          `${item.body.role}:${item.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')}`
        ]
      : []
  )
}

it.each([
  ['different words', 'Shorter', 'In French'],
  ['the same words twice', 'Again', 'Again']
])('keeps messages agy read together in one reply: %s', async (_, second, third) => {
  const sessionId = `session-read-together-${second}-${third}`
  const harness = await setupHarness(sessionId)
  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Tell a story',
    reply: 'Once.',
    turnIndex: 1
  })
  await seedReadTogether(
    live,
    sessionId,
    [
      ['msg-2', second],
      ['msg-3', third]
    ],
    'One reply.'
  )
  await live.close()

  const kept = [
    'user:Tell a story',
    'assistant:Once.',
    `user:${second}`,
    `user:${third}`,
    'assistant:One reply.'
  ]
  expect(
    await messagesAfterReopen(
      harness,
      agyTranscript('Tell a story', '> Once.', second, third, '> One reply.')
    )
  ).toEqual(kept)
})

it('keeps messages agy read together when stopped before it replied', async () => {
  const sessionId = 'session-read-together-stopped'
  const harness = await setupHarness(sessionId)
  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Tell a story',
    reply: 'Once.',
    turnIndex: 1
  })
  await seedReadTogether(
    live,
    sessionId,
    [
      ['msg-2', 'Shorter'],
      ['msg-3', 'In French']
    ],
    null
  )
  await live.close()

  expect(
    await messagesAfterReopen(
      harness,
      agyTranscript('Tell a story', '> Once.', 'Shorter', 'In French')
    )
  ).toEqual(['user:Tell a story', 'assistant:Once.', 'user:Shorter', 'user:In French'])
})

it.each([
  ['none of them', ['Tell a story']],
  ['only the first', ['Tell a story', 'Shorter']]
])('keeps every message Stop left waiting when agy recorded %s', async (_, recorded) => {
  const sessionId = `session-stopped-waiting-${recorded.length}`
  const harness = await setupHarness(sessionId)
  const live = await harness.openForWrite()
  const running = await seedCancelledNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Tell a story',
    turnIndex: 1
  })
  const scope = {
    kind: 'turn' as const,
    turnItemId: running.turnItem.itemId
  }
  await userMessage(live, 'msg-2', 'Shorter', scope)
  await userMessage(live, 'msg-3', 'In French', scope)
  await live.close()

  expect(await messagesAfterReopen(harness, agyTranscript(...recorded))).toEqual([
    'user:Tell a story',
    'user:Shorter',
    'user:In French'
  ])
})

async function admitUserSubmission(
  live: Live,
  sessionId: string,
  clientMessageId: string,
  text: string,
  turnScope: AgentJournalTurnScope
): Promise<void> {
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
  await live.resolveDispatch({ clientMessageId, fence: 1, state: 'pending', turnScope })
}

async function acceptUserSubmission(
  live: Live,
  clientMessageId: string,
  options?: {
    answeredInTurn?: { turn: AgentJournalItemIdentity; via: 'steer' }
    notAnswered?: AgentJournalNotAnswered
  }
): Promise<void> {
  await live.settleLateDispatch({
    clientMessageId,
    fence: 1,
    state: 'accepted',
    providerIdentity: { provider: 'orca', clientMessageId },
    ...(options?.answeredInTurn ? { answeredInTurn: options.answeredInTurn } : {}),
    ...(options?.notAnswered ? { notAnswered: options.notAnswered } : {})
  })
}

function patchSubmissionPayload(
  root: string,
  sessionId: string,
  clientMessageId: string,
  path: string,
  sqlValueExpr: string,
  bindValue?: string
): void {
  const db = new Database(journalDomainDatabasePath(join(root, 'state')))
  try {
    const stmt = db.prepare(
      `UPDATE journal_submission_attempts
       SET payload_json = json_set(payload_json, ?, ${sqlValueExpr})
       WHERE session_id = ? AND message_id = ? AND current = 1`
    )
    if (bindValue !== undefined) {
      stmt.run(path, bindValue, sessionId, clientMessageId)
    } else {
      stmt.run(path, sessionId, clientMessageId)
    }
  } finally {
    db.close()
  }
}

it.each<[string, string, boolean?]>([
  ['different reply', 'Second reply.'],
  ['identical reply', 'One reply.'],
  ['identical reply with thread error status', 'One reply.', true]
])(
  'detects an outside rewind of a later same-text turn after an accepted read-together steer (%s)',
  async (label, laterReply, withErrorStatus) => {
    const sessionId = `session-answered-steer-rewind-${label}`
    const harness = await setupHarness(sessionId)
    const live = await harness.openForWrite()
    const first = await seedCompletedNativeTurn(live, {
      sessionId,
      clientMessageId: 'msg-1',
      prompt: 'Tell a story',
      reply: 'Once.',
      turnIndex: 1
    })
    const firstTurnScope: AgentJournalTurnScope = {
      kind: 'turn',
      turnItemId: first.turnItem.itemId
    }
    await admitUserSubmission(live, sessionId, 'msg-2', 'Shorter', firstTurnScope)
    await admitUserSubmission(live, sessionId, 'msg-3', 'Again', firstTurnScope)

    const groupTurnId = `p:${PROVIDER_SESSION_ID}:prompt:msg-2`
    const groupTurnIdentity: AgentJournalItemIdentity = {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `turn-lifecycle:${groupTurnId}`
    }
    const groupTurn = await live.appendItem(
      groupTurnIdentity,
      {
        kind: 'turn',
        turnId: groupTurnId,
        state: 'completed',
        outcome: 'success',
        startedAt: NOW + 2000,
        completedAt: NOW + 2500,
        userItemId: 'orca:msg-2'
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await acceptUserSubmission(live, 'msg-2')
    await acceptUserSubmission(live, 'msg-3', {
      answeredInTurn: { turn: groupTurnIdentity, via: 'steer' }
    })
    await live.appendItem(
      {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId,
        recordId: `item:p:${PROVIDER_SESSION_ID}:reply:msg-2`
      },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'One reply.' }] },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: groupTurn.itemId } }
    )
    expect(await live.reads.submission('msg-3')).toMatchObject({
      dispatchState: 'accepted',
      answeredInTurn: { turnItemId: groupTurn.itemId, via: 'steer' }
    })
    if (withErrorStatus) {
      await live.appendItem(
        {
          provider: 'legacy',
          agent: 'antigravity',
          sessionId,
          recordId: `item:p:${PROVIDER_SESSION_ID}:err:msg-3`
        },
        { kind: 'status', text: 'Antigravity exited.', tone: 'error' },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }

    await admitUserSubmission(live, sessionId, 'msg-4', 'Again', AGENT_JOURNAL_THREAD_SCOPE)
    const laterTurnId = `p:${PROVIDER_SESSION_ID}:prompt:msg-4`
    const laterTurn = await live.appendItem(
      {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId,
        recordId: `turn-lifecycle:${laterTurnId}`
      },
      {
        kind: 'turn',
        turnId: laterTurnId,
        state: 'completed',
        outcome: 'success',
        startedAt: NOW + 4000,
        completedAt: NOW + 4500,
        userItemId: 'orca:msg-4'
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await live.appendItem(
      {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId,
        recordId: `item:p:${PROVIDER_SESSION_ID}:reply:msg-4`
      },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: laterReply }] },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: laterTurn.itemId } }
    )
    await acceptUserSubmission(live, 'msg-4')
    await live.close()

    expect(
      await messagesAfterReopen(
        harness,
        agyTranscript('Tell a story', '> Once.', 'Shorter', 'Again', '> One reply.')
      )
    ).toEqual([
      'user:Tell a story',
      'assistant:Once.',
      'user:Shorter',
      'user:Again',
      'assistant:One reply.'
    ])
  }
)

it('does not treat answeredInTurn: null as an answered steer on an unrecorded mid-turn send', async () => {
  const sessionId = 'session-nullable-answered-in-turn'
  const harness = await setupHarness(sessionId)
  const live = await harness.openForWrite()
  const running = await seedCancelledNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Tell a story',
    turnIndex: 1
  })
  await admitUserSubmission(live, sessionId, 'msg-2', 'Try again', {
    kind: 'turn',
    turnItemId: running.turnItem.itemId
  })
  await acceptUserSubmission(live, 'msg-2')
  patchSubmissionPayload(harness.root, sessionId, 'msg-2', '$.answeredInTurn', "json('null')")
  expect(await live.reads.submission('msg-2')).toMatchObject({
    dispatchState: 'accepted',
    answeredInTurn: null
  })
  await live.close()

  expect(await messagesAfterReopen(harness, agyTranscript('Tell a story'))).toEqual([
    'user:Tell a story',
    'user:Try again'
  ])
})

it.each(['stop', 'close'] as const)(
  'keeps an unrecorded %s-marked steer even behind a completed turn without a turn scope',
  async (notAnswered) => {
    const sessionId = `session-not-answered-${notAnswered}`
    const harness = await setupHarness(sessionId)
    const live = await harness.openForWrite()
    await seedCompletedNativeTurn(live, {
      sessionId,
      clientMessageId: 'msg-1',
      prompt: 'Tell a story',
      reply: 'Once.',
      turnIndex: 1
    })
    await admitUserSubmission(live, sessionId, 'msg-2', 'Try again', AGENT_JOURNAL_THREAD_SCOPE)
    await acceptUserSubmission(live, 'msg-2', { notAnswered })
    expect(await live.reads.submission('msg-2')).toMatchObject({
      dispatchState: 'accepted',
      notAnswered
    })
    await live.close()

    expect(await messagesAfterReopen(harness, agyTranscript('Tell a story', '> Once.'))).toEqual([
      'user:Tell a story',
      'assistant:Once.',
      'user:Try again'
    ])
  }
)

it('ignores unrecognized notAnswered values on a normal turn so its outside rewind is detected', async () => {
  const sessionId = 'session-unrecognized-not-answered'
  const harness = await setupHarness(sessionId)
  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Tell a story',
    reply: 'Once.',
    turnIndex: 1
  })
  await admitUserSubmission(live, sessionId, 'msg-2', 'Rewound message', AGENT_JOURNAL_THREAD_SCOPE)
  await acceptUserSubmission(live, 'msg-2')
  patchSubmissionPayload(harness.root, sessionId, 'msg-2', '$.notAnswered', '?', 'future-reason')
  expect(await live.reads.submission('msg-2')).toMatchObject({
    dispatchState: 'accepted',
    notAnswered: 'future-reason'
  })
  await live.close()

  expect(await messagesAfterReopen(harness, agyTranscript('Tell a story', '> Once.'))).toEqual([
    'user:Tell a story',
    'assistant:Once.'
  ])
})

it('keeps the retry tool when an unanswered steer shifts its reply onto an earlier step', async () => {
  const sessionId = 'retry-after-stop'
  const harness = await setupHarness(sessionId)
  const live = await harness.openForWrite()
  const prompt = 'Continue'
  const fail = async (id: string) => {
    const options = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    await live.appendItem(
      { provider: 'orca', clientMessageId: id },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: prompt }] },
      options
    )
    await live.appendItem(
      {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId,
        recordId: `item:p:${PROVIDER_SESSION_ID}:err:${id}`
      },
      { kind: 'status', text: 'plan model not specified', tone: 'error' },
      options
    )
  }
  await admitUserSubmission(live, sessionId, 'stopped', prompt, AGENT_JOURNAL_THREAD_SCOPE)
  await acceptUserSubmission(live, 'stopped', { notAnswered: 'stop' })
  await fail('first')
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'retry',
    prompt,
    reply: 'Done.',
    turnIndex: 3,
    toolCall: { id: 'migration', name: 'run_command' }
  })
  await fail('last')
  await live.close()

  await harness.writeTranscript(
    [
      agyLine(0, 'USER_INPUT', prompt, 3.1),
      agyLine(1, 'PLANNER_RESPONSE', 'Done.', 3.4),
      agyLine(2, 'USER_INPUT', prompt, 4)
    ],
    10
  )
  const { journal } = await harness.openAtRest()
  const items = await harness.readItems(journal)
  expect(items.flatMap(({ body }) => (body.kind === 'tool-call' ? [body.callId] : []))).toEqual([
    'migration'
  ])
})
