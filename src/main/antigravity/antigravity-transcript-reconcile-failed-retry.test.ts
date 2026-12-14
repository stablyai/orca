import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCancelledNativeTurn,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness,
  TEST_NOW,
  TEST_PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'

afterEach(cleanupAntigravityReconcileHarnesses)

it('defers a rewind when the original comparison would delete a proven successful retry', async () => {
  const sessionId = 'agy-retry-retention-conflict'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const live = await harness.openForWrite()
  await seedExecutorFailure(live, sessionId)
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'retry',
    prompt: 'Inspect the build',
    reply: 'The build passes.',
    toolCall: { id: 'build-check', name: 'run_command' },
    turnIndex: 2
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'following',
    prompt: 'Inspect the tests',
    reply: 'The tests pass.',
    toolCall: { id: 'test-check', name: 'run_command' },
    turnIndex: 3
  })
  const before = live.cursor()
  await live.close()
  await harness.writeTranscript(
    [
      transcriptLine(0, 'user', 'Inspect the build'),
      transcriptLine(1, 'assistant', 'The build passes.')
    ],
    10
  )
  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(before)
  expect(
    (await harness.readItems(reopened.journal)).flatMap((item) =>
      item.body.kind === 'tool-call' ? [item.body.callId] : []
    )
  ).toEqual(['build-check', 'test-check'])
})

function transcriptLine(step: number, role: 'user' | 'assistant', text: string): string {
  return JSON.stringify({
    step_index: step,
    source: role === 'user' ? 'USER_EXPLICIT' : 'MODEL',
    type: role === 'user' ? 'USER_INPUT' : 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: new Date(TEST_NOW + (step + 10) * 1000).toISOString(),
    content: role === 'user' ? `<USER_REQUEST>${text}</USER_REQUEST>` : text
  })
}

async function seedExecutorFailure(
  live: Parameters<typeof seedCompletedNativeTurn>[0],
  sessionId: string
) {
  const failedUser = await live.appendItem(
    { provider: 'orca', clientMessageId: 'failed' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Inspect the build' }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const failedTurnId = `p:${TEST_PROVIDER_SESSION_ID}:prompt:failed`
  const failedTurn = await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `turn-lifecycle:${failedTurnId}`
    },
    {
      kind: 'turn',
      turnId: failedTurnId,
      state: 'completed',
      outcome: 'failure',
      userItemId: failedUser.itemId,
      startedAt: TEST_NOW + 1000,
      completedAt: TEST_NOW + 1500
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await live.appendItem(
    { provider: 'orca', clientMessageId: 'executor-failure' },
    { kind: 'status', text: 'failed to construct executor: plan model not specified' },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: failedTurn.itemId } }
  )
  return failedTurn
}

it('preserves an identical successful retry after an unrecorded failure, while still importing continuation and honoring an actual rewind', async () => {
  const sessionId = 'agy-failed-opener-retry'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const live = await harness.openForWrite()
  await seedExecutorFailure(live, sessionId)
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'retry',
    prompt: 'Inspect the build',
    reply: 'The build passes.',
    toolCall: { id: 'build-check', name: 'run_command' },
    turnIndex: 2
  })
  const before = live.cursor()
  await live.close()

  const retryTranscript = [
    transcriptLine(0, 'user', 'Inspect the build'),
    transcriptLine(1, 'assistant', 'The build passes.')
  ]
  await harness.writeTranscript(retryTranscript, 10)
  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(before)
  const messages = async () =>
    (await harness.readItems(reopened.journal)).flatMap((item) =>
      item.body.kind === 'message'
        ? [
            `${item.body.role}:${item.body.blocks
              .flatMap((block) => (block.type === 'text' ? [block.text] : []))
              .join('\n')}`
          ]
        : []
    )
  expect(await messages()).toEqual([
    'user:Inspect the build',
    'user:Inspect the build',
    'assistant:The build passes.'
  ])
  expect(
    (await harness.readItems(reopened.journal)).filter((item) => item.body.kind === 'tool-call')
  ).toHaveLength(1)

  await harness.writeTranscript(
    [
      ...retryTranscript,
      transcriptLine(2, 'user', 'Check the tests too'),
      transcriptLine(3, 'assistant', 'The tests pass.')
    ],
    20
  )
  await harness.refreshAtRest(reopened)
  expect(await messages()).toEqual([
    'user:Inspect the build',
    'user:Inspect the build',
    'assistant:The build passes.',
    'user:Check the tests too',
    'assistant:The tests pass.'
  ])

  // A transcript that really kept only the failed prompt does not contain the retry's reply.
  await harness.writeTranscript([transcriptLine(0, 'user', 'Inspect the build')], 30)
  await harness.refreshAtRest(reopened)
  expect(await messages()).toEqual(['user:Inspect the build'])
  expect(
    (await harness.readItems(reopened.journal)).filter((item) => item.body.kind === 'tool-call')
  ).toHaveLength(0)
})

it('aligns a failed retry before deciding which steers the provider omitted, preserving following native tools', async () => {
  const sessionId = 'agy-failed-retry-recorded-steer'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const live = await harness.openForWrite()
  const failed = await seedExecutorFailure(live, sessionId)
  await live.appendItem(
    { provider: 'orca', clientMessageId: 'unrecorded-steer' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Use the current checkout' }] },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: failed.itemId } }
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'retry',
    prompt: 'Inspect the build',
    reply: 'The build passes.',
    turnIndex: 2
  })
  const stopped = await seedCancelledNativeTurn(live, {
    sessionId,
    clientMessageId: 'stopped',
    prompt: 'Inspect the docs',
    turnIndex: 3
  })
  await live.appendItem(
    { provider: 'orca', clientMessageId: 'recorded-steer' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check the examples too' }] },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: stopped.turnItem.itemId } }
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'following',
    prompt: 'Inspect the tests',
    reply: 'The tests pass.',
    toolCall: { id: 'following-check', name: 'run_command' },
    turnIndex: 4
  })
  const before = live.cursor()
  await live.close()
  await harness.writeTranscript(
    [
      transcriptLine(0, 'user', 'Inspect the build'),
      transcriptLine(1, 'assistant', 'The build passes.'),
      transcriptLine(2, 'user', 'Inspect the docs'),
      transcriptLine(3, 'user', 'Check the examples too'),
      transcriptLine(4, 'user', 'Inspect the tests'),
      transcriptLine(5, 'assistant', 'The tests pass.')
    ],
    10
  )
  const reopened = await harness.openAtRest()
  expect(
    (await harness.readItems(reopened.journal)).flatMap((item) =>
      item.body.kind === 'tool-call' ? [item.body.callId] : []
    )
  ).toEqual(['following-check'])
  expect(reopened.journal.cursor()).toEqual(before)
})

it('preserves a later native reply when repeated steers only align after another steer is omitted', async () => {
  const sessionId = 'agy-failed-retry-repeated-steers'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const live = await harness.openForWrite()
  await seedExecutorFailure(live, sessionId)
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'retry',
    prompt: 'Inspect the build',
    reply: 'The build passes.',
    turnIndex: 2
  })
  const stopped = await seedCancelledNativeTurn(live, {
    sessionId,
    clientMessageId: 'stopped',
    prompt: 'Inspect the docs',
    turnIndex: 3
  })
  for (const [clientMessageId, text] of [
    ['steer-a', 'Inspect the tests'],
    ['steer-b', 'Inspect the tests'],
    ['steer-c', 'Inspect the docs']
  ]) {
    await live.appendItem(
      { provider: 'orca', clientMessageId: clientMessageId! },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: text! }] },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: stopped.turnItem.itemId } }
    )
  }
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'following',
    prompt: 'Inspect the tests',
    reply: 'The tests pass.',
    toolCall: { id: 'following-check', name: 'run_command' },
    turnIndex: 4
  })
  const before = live.cursor()
  await live.close()
  await harness.writeTranscript(
    [
      transcriptLine(0, 'user', 'Inspect the build'),
      transcriptLine(1, 'assistant', 'The build passes.'),
      transcriptLine(2, 'user', 'Inspect the docs'),
      transcriptLine(3, 'user', 'Inspect the tests'),
      transcriptLine(4, 'user', 'Inspect the tests'),
      transcriptLine(5, 'assistant', 'The tests pass.')
    ],
    10
  )
  const reopened = await harness.openAtRest()
  expect(
    (await harness.readItems(reopened.journal)).flatMap((item) =>
      item.body.kind === 'tool-call' ? [item.body.callId] : []
    )
  ).toEqual(['following-check'])
  expect(reopened.journal.cursor()).toEqual(before)
})
