import { afterEach, expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalWriterStep } from '../native-chat/agent-session-journal/writing/journal-writer-step'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness,
  TEST_NOW,
  TEST_PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'

afterEach(async () => {
  vi.restoreAllMocks()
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

const STREAM_TEXT = 'Streaming notes. '.repeat(40)

type Journal = Awaited<
  ReturnType<Awaited<ReturnType<typeof setupAntigravityReconcileHarness>>['openForWrite']>
>

function streamSnapshot(sessionId: string, text: string): JournalWriterStep {
  const body = {
    kind: 'message' as const,
    role: 'assistant' as const,
    blocks: [{ type: 'text' as const, text }]
  }
  return {
    kind: 'resolved-item',
    resolution: {
      kind: 'text-snapshot',
      identity: {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId,
        recordId: `item:p:${TEST_PROVIDER_SESSION_ID}:stream:notes`
      },
      body
    },
    options: { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE },
    reservedBytes: Buffer.byteLength(JSON.stringify(body)) + 1024
  }
}

/** Two kept-turn chats whose rewound turn is followed by a thread stream with an appended tail. */
async function seedRewindableChatWithTail(sessionId: string) {
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const live: Journal = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Inspect repository',
    reply: 'Repository inspected.',
    turnIndex: 1
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-2',
    prompt: 'Patch build script',
    reply: 'Patched.',
    turnIndex: 2
  })
  await live.appendSteps([streamSnapshot(sessionId, STREAM_TEXT)])
  await live.appendSteps([streamSnapshot(sessionId, `${STREAM_TEXT}and a tail.`)])
  await live.close()
  await harness.writeTranscript(
    [
      userLine(0, 'Inspect repository', 1),
      replyLine(1, 'Repository inspected.', 2),
      userLine(2, 'Patch build script', 10),
      replyLine(3, 'Patched.', 11)
    ],
    10
  )
  const opened = await harness.openAtRest()
  const streamId = agentJournalItemKey({
    provider: 'legacy',
    agent: 'antigravity',
    sessionId,
    recordId: `item:p:${TEST_PROVIDER_SESSION_ID}:stream:notes`
  })
  // The stored payload keeps its first revision; only the whole read joins the tail's.
  const previews: AgentJournalRenderItem[] = []
  await opened.journal.reads.visitItems(
    { kinds: ['message'], outputs: 'preview' },
    (id, _sequence, _body, _linkage, item) => {
      if (id === streamId) {
        previews.push(item)
      }
    }
  )
  const whole = await opened.journal.reads.item(streamId)
  expect(previews).toHaveLength(1)
  expect(previews[0]!.shortened).toBeUndefined()
  expect(whole?.revision).toBe(previews[0]!.revision + 1)
  expect(await opened.journal.reads.itemRevisions([streamId])).toEqual([
    { itemId: streamId, canonicalItemId: streamId, revision: whole!.revision, removed: false }
  ])
  await harness.writeTranscript(
    [
      userLine(0, 'Inspect repository', 1),
      replyLine(1, 'Repository inspected.', 2),
      userLine(2, 'Rewrite build script', 30),
      replyLine(3, 'Rewrote it.', 31)
    ],
    30
  )
  return { harness, opened, streamId }
}

const texts = (items: readonly AgentJournalRenderItem[]) =>
  items.flatMap((item) =>
    item.body.kind === 'message'
      ? [
          `${item.body.role}:${item.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')}`
        ]
      : []
  )

it('rewinds past a thread stream whose text tail outlived its stored payload revision', async () => {
  const { harness, opened, streamId } = await seedRewindableChatWithTail('session-tail-rewind')

  await harness.refreshAtRest(opened)

  expect(await opened.journal.reads.item(streamId)).toBeNull()
  expect(await opened.journal.reads.itemRevisions([streamId, 'never-saved'])).toEqual([
    { itemId: streamId, canonicalItemId: streamId, revision: null, removed: true },
    { itemId: 'never-saved', canonicalItemId: 'never-saved', revision: null, removed: false }
  ])
  expect(texts(await harness.readItems(opened.journal))).toEqual([
    'user:Inspect repository',
    'assistant:Repository inspected.',
    'user:Rewrite build script',
    'assistant:Rewrote it.'
  ])
})

it('drops a rewind whose tombstoned row was revised after planning, then retries cleanly', async () => {
  const sessionId = 'session-tail-rewind-race'
  const { harness, opened, streamId } = await seedRewindableChatWithTail(sessionId)
  const appendSteps = opened.journal.appendSteps.bind(opened.journal)
  let raced = 0
  vi.spyOn(opened.journal, 'appendSteps').mockImplementation(async (steps, beforeRun) => {
    const settlement = steps[0]
    if (
      raced === 0 &&
      settlement?.kind === 'settlement' &&
      settlement.resolution.kind === 'history-catch-up' &&
      settlement.resolution.mutations.some((mutation) => mutation.kind === 'tombstone')
    ) {
      raced++
      await appendSteps([streamSnapshot(sessionId, `${STREAM_TEXT}and a tail. More.`)])
      // Only the revised row may refuse it: the commit sees the cursor it now expects.
      const cursor = await opened.journal.reads.physicalCursor()
      return appendSteps(
        [
          {
            ...settlement,
            resolution: { ...settlement.resolution, expectedCursor: cursor }
          }
        ],
        beforeRun
      )
    }
    return appendSteps(steps, beforeRun)
  })

  await harness.refreshAtRest(opened)

  expect(raced).toBe(1)
  const kept = await opened.journal.reads.item(streamId)
  expect(kept?.body).toMatchObject({
    blocks: [{ type: 'text', text: `${STREAM_TEXT}and a tail. More.` }]
  })
  expect(texts(await harness.readItems(opened.journal))).toContain('user:Patch build script')

  await harness.refreshAtRest(opened)

  expect(await opened.journal.reads.item(streamId)).toBeNull()
  expect(texts(await harness.readItems(opened.journal))).toEqual([
    'user:Inspect repository',
    'assistant:Repository inspected.',
    'user:Rewrite build script',
    'assistant:Rewrote it.'
  ])
})
