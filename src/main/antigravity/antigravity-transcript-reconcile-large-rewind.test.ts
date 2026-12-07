import { afterEach, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { journalPayload } from '../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness,
  TEST_NOW,
  TEST_PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'

afterEach(async () => {
  await cleanupAntigravityReconcileHarnesses()
})

const at = (seconds: number) => new Date(TEST_NOW + seconds * 1000).toISOString()
const userLine = (stepIndex: number, text: string, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: at(seconds),
    content: `<USER_REQUEST>${text}</USER_REQUEST>`
  })
const replyLine = (stepIndex: number, text: string, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: at(seconds),
    model: 'gemini-4-neon-high',
    content: text
  })

// Each output stays under the 64 KiB saved-output cap; together they pass the 16 MiB a whole-item
// observation may return.
const OUTPUT = 'build-log '.repeat(6_300)
const OUTPUT_ROWS = 280

const texts = (items: readonly AgentJournalRenderItem[]) =>
  items.flatMap((item) =>
    item.body.kind === 'message'
      ? [
          `${item.body.role}:${item.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')}`
        ]
      : []
  )

it('rewinds a turn whose tool outputs together exceed a whole-item read', async () => {
  const sessionId = 'session-large-rewind'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Inspect repository',
    reply: 'Repository inspected.',
    turnIndex: 1
  })
  const { turnItem } = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-2',
    prompt: 'Run the build',
    reply: 'Built.',
    turnIndex: 2
  })
  for (let index = 0; index < OUTPUT_ROWS; index++) {
    await live.appendItem(
      {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId,
        recordId: `item:p:${TEST_PROVIDER_SESSION_ID}:tool:build-${index}`
      },
      {
        kind: 'tool-call',
        callId: `build-${index}`,
        name: 'run_command',
        input: { command: 'pnpm build' },
        state: 'completed',
        output: journalPayload(OUTPUT)
      },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: turnItem.itemId } }
    )
  }
  await live.close()
  expect(OUTPUT_ROWS * OUTPUT.length).toBeGreaterThan(16 * 1024 * 1024)
  await harness.writeTranscript(
    [
      userLine(0, 'Inspect repository', 1),
      replyLine(1, 'Repository inspected.', 2),
      userLine(2, 'Run the build', 10),
      replyLine(3, 'Built.', 11)
    ],
    10
  )
  const opened = await harness.openAtRest()
  await harness.writeTranscript(
    [
      userLine(0, 'Inspect repository', 1),
      replyLine(1, 'Repository inspected.', 2),
      userLine(2, 'Run the tests', 30),
      replyLine(3, 'Tests pass.', 31)
    ],
    30
  )

  await harness.refreshAtRest(opened)

  const items = await harness.readItems(opened.journal)
  expect(items.some((item) => item.body.kind === 'tool-call')).toBe(false)
  expect(texts(items)).toEqual([
    'user:Inspect repository',
    'assistant:Repository inspected.',
    'user:Run the tests',
    'assistant:Tests pass.'
  ])
})
