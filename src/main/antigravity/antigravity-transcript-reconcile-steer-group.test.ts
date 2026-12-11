import { afterEach, expect, it } from 'vitest'
import type { AgentJournalTurnScope } from '../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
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
const agyLine = (step: number, type: 'USER_INPUT' | 'PLANNER_RESPONSE', text: string) =>
  JSON.stringify({
    step_index: step,
    source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : 'MODEL',
    type,
    status: 'DONE',
    created_at: at(step),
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
