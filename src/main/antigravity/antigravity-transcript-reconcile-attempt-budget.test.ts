import { afterEach, expect, it } from 'vitest'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCancelledNativeTurn,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness,
  TEST_NOW
} from './antigravity-transcript-reconcile.test-fixture'

afterEach(cleanupAntigravityReconcileHarnesses)

it('keeps the durable journal unchanged when repeated steers exceed the bounded alignment search', async () => {
  const sessionId = 'agy-repeated-steer-alignment-budget'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const live = await harness.openForWrite()
  const stopped = await seedCancelledNativeTurn(live, {
    sessionId,
    clientMessageId: 'stopped',
    prompt: 'Inspect the docs',
    turnIndex: 1
  })
  for (let index = 0; index < 384; index++) {
    await live.appendItem(
      { provider: 'orca', clientMessageId: `steer-${index}` },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check the examples' }] },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: stopped.turnItem.itemId } }
    )
  }
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'following',
    prompt: 'Inspect the build',
    reply: 'The build passes.',
    toolCall: { id: 'build-check', name: 'run_command' },
    turnIndex: 2
  })
  const before = live.cursor()
  await live.close()
  await harness.writeTranscript(
    ['Inspect the docs', ...Array<string>(192).fill('Check the examples')].map((text, index) =>
      JSON.stringify({
        step_index: index,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: new Date(TEST_NOW + (index + 10) * 1000).toISOString(),
        content: `<USER_REQUEST>${text}</USER_REQUEST>`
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
  ).toEqual(['build-check'])
})
