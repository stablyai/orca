import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness,
  TEST_NOW,
  TEST_PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'

afterEach(cleanupAntigravityReconcileHarnesses)

it('retains native turns when failure alignment would turn a previously unconfirmed rewind into a deletion', async () => {
  const sessionId = 'agy-retry-native-preservation'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const live = await harness.openForWrite()
  const fail = async (clientMessageId: string, prompt: string, providerTurnId?: string) => {
    const user = await live.appendItem(
      { provider: 'orca', clientMessageId },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: prompt }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const turnId = `p:${TEST_PROVIDER_SESSION_ID}:prompt:${clientMessageId}`
    await live.appendItem(
      { provider: 'legacy', agent: 'antigravity', sessionId, recordId: `turn-lifecycle:${turnId}` },
      {
        kind: 'turn',
        turnId,
        state: 'completed',
        outcome: 'failure',
        userItemId: user.itemId,
        startedAt: TEST_NOW,
        completedAt: TEST_NOW + 500,
        ...(providerTurnId ? { providerTurnId } : {})
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
  await fail('first-failure', 'Run lint')
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'retry',
    prompt: 'continue',
    reply: 'Lint passed.',
    turnIndex: 2
  })
  await fail('second-failure', 'Run lint')
  await fail('recorded-failure', 'continue', 'provider-recorded-failure')
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'following',
    prompt: 'Ship it',
    reply: 'Ready to ship.',
    toolCall: { id: 'ship-check', name: 'run_command' },
    turnIndex: 5
  })
  const before = live.cursor()
  await live.close()
  await harness.writeTranscript(
    [
      ['user', 'continue'],
      ['assistant', 'Lint passed.'],
      ['user', 'continue'],
      ['user', 'Ship it'],
      ['assistant', 'Ready to ship.']
    ].map(([role, text], index) =>
      JSON.stringify({
        step_index: index,
        source: role === 'user' ? 'USER_EXPLICIT' : 'MODEL',
        type: role === 'user' ? 'USER_INPUT' : 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: new Date(TEST_NOW + (index + 10) * 1000).toISOString(),
        content: role === 'user' ? `<USER_REQUEST>${text}</USER_REQUEST>` : text
      })
    ),
    10
  )
  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(before)
  expect(
    (await harness.readItems(reopened.journal)).flatMap((item) =>
      item.body.kind === 'tool-call' ? [item.body.callId] : []
    )
  ).toEqual(['ship-check'])
})
