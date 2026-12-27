import { afterEach, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCancelledNativeTurn,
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

function summarizeConversation(items: readonly AgentJournalRenderItem[]) {
  return items.map((item) => {
    if (item.body.kind === 'message') {
      const text = item.body.blocks
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('\n')
      return `${item.body.role}:${text}`
    }
    if (item.body.kind === 'tool-call') {
      return `tool:${item.body.name}`
    }
    if (item.body.kind === 'diff') {
      return `diff:${item.body.path}`
    }
    if (item.body.kind === 'approval') {
      return `approval:${item.body.title}`
    }
    if (item.body.kind === 'status') {
      return `status:${item.body.presentation ?? item.body.text}`
    }
    return `${item.body.kind}:${item.body.kind === 'turn' ? (item.body.outcome ?? '') : ''}`
  })
}

it.each([
  ['stopped before its own turn opened', false],
  ['stopped in its own turn', true]
])('keeps a message sent mid-reply that agy has not recorded: %s', async (_, ownTurn) => {
  const sessionId = `session-unrecorded-steer-${ownTurn}`
  const harness = await setupHarness(sessionId)
  const live = await harness.openForWrite()
  const running = await seedCancelledNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Tell a story',
    turnIndex: 1
  })
  const steer = await live.appendItem(
    { provider: 'orca', clientMessageId: 'steer' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Try again' }] },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: running.turnItem.itemId } }
  )
  if (ownTurn) {
    const turnId = `p:${PROVIDER_SESSION_ID}:prompt:steer`
    await live.appendItem(
      { provider: 'legacy', agent: 'antigravity', sessionId, recordId: `turn-lifecycle:${turnId}` },
      {
        kind: 'turn',
        turnId,
        state: 'completed',
        outcome: 'cancellation',
        startedAt: NOW + 1500,
        completedAt: NOW + 1600,
        userItemId: steer.itemId
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
  const readMessages = async () => {
    const opened = await harness.openAtRest()
    const items = await harness.readItems(opened.journal)
    await opened.journal.close()
    return summarizeConversation(items).filter((row) => /^(user|assistant):/.test(row))
  }
  await live.close()
  await harness.writeTranscript([agyUserLine(0, 'Tell a story', 1)])
  expect(await readMessages()).toEqual(['user:Tell a story', 'user:Try again'])

  // The same words sent again, which agy did record, are not mistaken for the first ones.
  const continued = await harness.openForWrite()
  await seedCompletedNativeTurn(continued, {
    sessionId,
    clientMessageId: 'msg-2',
    prompt: 'Try again',
    reply: 'Once upon a time.',
    turnIndex: 2
  })
  await continued.close()
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Tell a story', 1),
      agyUserLine(1, 'Try again', 2),
      agyReplyLine(2, 'Once upon a time.', 3)
    ],
    1
  )
  expect(await readMessages()).toEqual([
    'user:Tell a story',
    'user:Try again',
    'user:Try again',
    'assistant:Once upon a time.'
  ])
})

const agyLines = (...items: string[]) =>
  items.map((t, i) =>
    t.startsWith('> ') ? agyReplyLine(i, t.slice(2), i + 1) : agyUserLine(i, t, i + 1)
  )

it('keeps omitted failures and their retries without hiding a genuine rewind', async () => {
  const s = 'session-sta-29572-failures'
  const h = await setupHarness(s)
  type Live = Awaited<ReturnType<typeof h.openForWrite>>
  const leg = (recordId: string) =>
    ({ provider: 'legacy', agent: 'antigravity', sessionId: s, recordId }) as const
  const ok = (j: Live, clientMessageId: string, prompt: string, reply: string, turnIndex: number) =>
    seedCompletedNativeTurn(j, { sessionId: s, clientMessageId, prompt, reply, turnIndex })
  const fail = async (
    j: Live,
    id: string,
    prompt: string,
    text: string,
    extra?: Parameters<Live['appendItem']>[1] | null
  ) => {
    const user = await j.appendItem(
      { provider: 'orca', clientMessageId: id },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: prompt }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const turnId = `p:${PROVIDER_SESSION_ID}:prompt:${id}`
    const turn =
      extra === null
        ? null
        : await j.appendItem(
            leg(`turn-lifecycle:${turnId}`),
            {
              kind: 'turn',
              turnId,
              state: 'completed',
              outcome: 'failure',
              userItemId: user.itemId
            },
            { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
          )
    const turnScope = turn
      ? { kind: 'turn' as const, turnItemId: turn.itemId }
      : AGENT_JOURNAL_THREAD_SCOPE
    await j.appendItem(
      leg(`item:p:${PROVIDER_SESSION_ID}:err:${id}`),
      { kind: 'status', text, tone: 'error' },
      { fence: 1, turnScope }
    )
    if (extra) {
      await j.appendItem(leg(`item:p:${PROVIDER_SESSION_ID}:x:${id}`), extra, {
        fence: 1,
        turnScope
      })
    }
  }
  const kept =
    'user:Check|turn:success|assistant:OK.|user:Deploy|turn:failure|status:plan model not specified|user:Fix|status:Antigravity exited.'.split(
      '|'
    )
  const itemsOf = async (j: Awaited<ReturnType<typeof h.openAtRest>>['journal']) =>
    summarizeConversation(await h.readItems(j))

  // Reasoning and tool-call failures rewind normally; output-less failures (with/without turn row) survive.
  const l0 = await h.openForWrite()
  await ok(l0, 'm1', 'Check', 'OK.', 1)
  await fail(l0, 'm2r', 'Analyze', 'failed', {
    kind: 'message',
    role: 'reasoning',
    blocks: [{ type: 'text', text: 'Think' }]
  })
  await fail(l0, 'm2t', 'Tool', 'failed', {
    kind: 'tool-call',
    callId: 'tc-1',
    name: 'bash',
    input: {},
    state: 'completed'
  })
  await ok(l0, 'retry', 'Tool', 'Done.', 4)
  await fail(l0, 'first', 'Read', 'failed', {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'Yes.' }]
  })
  await ok(l0, 'again', 'Read', 'Yes.', 6)
  await l0.close()
  await h.writeTranscript(
    agyLines(
      'Check',
      '> OK.',
      'Analyze',
      'Tool',
      '> Done.',
      'Read',
      '> Yes.',
      'Outside',
      '> Imported.'
    ),
    4
  )
  const retry = await h.openAtRest()
  expect((await itemsOf(retry.journal)).slice(-18)).toEqual([
    'user:Tool',
    'turn:failure',
    'status:failed',
    'tool:bash',
    'user:Tool',
    'turn:success',
    'assistant:Done.',
    'user:Read',
    'turn:failure',
    'status:failed',
    'assistant:Yes.',
    'user:Read',
    'turn:success',
    'assistant:Yes.',
    'status:continued-outside',
    'user:Outside',
    'turn:',
    'assistant:Imported.'
  ])
  await retry.journal.close()
  await h.writeTranscript(agyLines('Check', '> OK.'), 5)
  const o0 = await h.openAtRest()
  expect(await itemsOf(o0.journal)).toEqual(kept.slice(0, 3))
  await o0.journal.close()

  const l1 = await h.openForWrite()
  await fail(l1, 'm2', 'Deploy', 'plan model not specified')
  await fail(l1, 'm3', 'Fix', 'Antigravity exited.', null)
  const c1 = l1.cursor()
  await l1.close()
  await h.writeTranscript(agyLines('Check', '> OK.'), 10)
  const o1 = await h.openAtRest()
  expect(o1.journal.cursor()).toEqual(c1)
  expect(await itemsOf(o1.journal)).toEqual(kept)
  await o1.journal.close()

  // Identical-prompt retry, unconfirmed guard, genuine rewind to reply-less failure, external reply, and imported drift before native failure.
  const l2 = await h.openForWrite()
  await ok(l2, 'm4', 'Fix', 'Fixed.', 4)
  await ok(l2, 'm5', 'Ship', 'Shipped.', 5)
  const c2 = l2.cursor()
  await l2.close()
  await h.writeTranscript(agyLines('Check', '> OK.', 'Fix', '> Fixed.', 'Ship', '> Shipped.'), 15)
  const o2 = await h.openAtRest()
  expect(o2.journal.cursor()).toEqual(c2)
  await h.writeTranscript(
    agyLines('Check', '> OK.', 'Fix', 'X', '> Fixed.', 'Ship', '> Shipped.'),
    20
  )
  await h.refreshAtRest(o2)
  expect(o2.journal.cursor()).toEqual(c2)
  await h.writeTranscript(agyLines('Check', '> OK.', 'Fix'), 25)
  await h.refreshAtRest(o2)
  expect(await itemsOf(o2.journal)).toEqual(kept)
  await h.writeTranscript(agyLines('Check', '> OK.', 'Fix', '> Ext.'), 30)
  await h.refreshAtRest(o2)
  expect(await itemsOf(o2.journal)).toEqual(
    kept.concat('status:continued-outside', 'user:Fix', 'turn:', 'assistant:Ext.')
  )
  await o2.journal.close()

  const l3 = await h.openForWrite()
  await fail(l3, 'm6', 'Native fail', 'plan model not specified')
  const c3 = l3.cursor()
  await l3.close()
  await h.writeTranscript(agyLines('Check', '> OK.', 'Fix', '> Edited.'), 35)
  expect((await h.openAtRest()).journal.cursor()).toEqual(c3)
})
