import { afterEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { proveAntigravityAdvance } from './antigravity-transcript-reconcile'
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

it('preserves a stopped final native turn with tool, diff, approval, and folded wakeup rows on assistant-text drift while supporting continuation and genuine rewind', async () => {
  const sessionId = 'session-sta-23504-stopped-final-turn'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Inspect repository',
    reply: 'Repository inspected.',
    toolCall: { id: 'tool-1', name: 'read_file' },
    turnIndex: 1
  })
  const cancelled = await seedCancelledNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-2',
    prompt: 'Patch build script',
    turnIndex: 2
  })
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:tool:tool-edit`
    },
    {
      kind: 'tool-call',
      callId: 'tool-edit',
      name: 'edit_file',
      input: { path: 'scripts/build.ts' },
      state: 'completed'
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: cancelled.turnItem.itemId } }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:diff:diff-1`
    },
    {
      kind: 'diff',
      path: 'scripts/build.ts',
      patch: {
        head: '@@ -1 +1 @@\n-old\n+new',
        byteLength: 21,
        digest: 'sha256:build-diff',
        truncated: false
      }
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: cancelled.turnItem.itemId } }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:approval:appr-1`
    },
    {
      kind: 'approval',
      title: 'Run pnpm build',
      detail: 'pnpm build',
      options: [{ id: 'allow', label: 'Allow once', intent: 'allow_once' }],
      resolution: {
        state: 'resolved',
        selectedOptionId: 'allow',
        resolvedBy: 'local',
        resolvedAt: NOW + 2200
      }
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: cancelled.turnItem.itemId } }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:reply:msg-2`
    },
    {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Started patching scripts/build.ts...' }]
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: cancelled.turnItem.itemId } }
  )
  const wakeupKey = `p:${PROVIDER_SESSION_ID}:agent:wake-after-stop`
  const wakeupIdentity = {
    provider: 'legacy' as const,
    agent: 'antigravity' as const,
    sessionId,
    recordId: `turn-lifecycle:${wakeupKey}`
  }
  const wakeupTurn = await live.appendItem(
    wakeupIdentity,
    {
      kind: 'turn',
      turnId: wakeupKey,
      state: 'completed',
      outcome: 'success',
      startedAt: NOW + 2500,
      completedAt: NOW + 2600,
      userItemId: agentJournalItemKey(wakeupIdentity)
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:reply:wake-after-stop`
    },
    {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Background check done.' }]
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: wakeupTurn.itemId } }
  )
  const cursorBefore = live.cursor()
  await live.close()

  // Same user prompt with differing assistant text must be a strict no-op.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Inspect repository', 1),
      agyReplyLine(1, 'Repository inspected.', 2),
      agyUserLine(2, 'Patch build script', 10),
      agyReplyLine(3, 'Finished patching scripts/build.ts before cancellation landed.', 11)
    ],
    10
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Inspect repository',
    'turn:success',
    'tool:read_file',
    'assistant:Repository inspected.',
    'user:Patch build script',
    'turn:cancellation',
    'status:Cancellation requested.',
    'tool:edit_file',
    'diff:scripts/build.ts',
    'approval:Run pnpm build',
    'assistant:Started patching scripts/build.ts...',
    'turn:success',
    'assistant:Background check done.'
  ])

  // External continuation after the stopped turn preserves all native rows and appends cleanly.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Inspect repository', 1),
      agyReplyLine(1, 'Repository inspected.', 2),
      agyUserLine(2, 'Patch build script', 10),
      agyReplyLine(3, 'Finished patching scripts/build.ts before cancellation landed.', 11),
      agyUserLine(4, 'Verify dist output', 20),
      agyReplyLine(5, 'Dist output looks good.', 21)
    ],
    20
  )
  await harness.refreshAtRest(reopened)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Inspect repository',
    'turn:success',
    'tool:read_file',
    'assistant:Repository inspected.',
    'user:Patch build script',
    'turn:cancellation',
    'status:Cancellation requested.',
    'tool:edit_file',
    'diff:scripts/build.ts',
    'approval:Run pnpm build',
    'assistant:Started patching scripts/build.ts...',
    'turn:success',
    'assistant:Background check done.',
    'status:continued-outside',
    'user:Verify dist output',
    'turn:',
    'assistant:Dist output looks good.'
  ])

  // Genuine rewind with revised user prompt still tombstones the stopped turn and replaces it.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Inspect repository', 1),
      agyReplyLine(1, 'Repository inspected.', 2),
      agyUserLine(2, 'Rewrite build script from scratch', 30),
      agyReplyLine(3, 'Rewrote build script.', 31)
    ],
    30
  )
  await harness.refreshAtRest(reopened)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Inspect repository',
    'turn:success',
    'tool:read_file',
    'assistant:Repository inspected.',
    'status:continued-outside',
    'user:Rewrite build script from scratch',
    'turn:',
    'assistant:Rewrote build script.'
  ])
})

it('preserves a failed final native turn with empty assistant text on assistant drift and still supports pure rewind', async () => {
  const sessionId = 'session-sta-23504-failed-final-turn'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Check health',
    reply: 'Healthy.',
    toolCall: { id: 'tool-1', name: 'read_file' },
    turnIndex: 1
  })
  const failedUser = await live.appendItem(
    { provider: 'orca', clientMessageId: 'msg-failed' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Apply migration' }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const failedTurnKey = `p:${PROVIDER_SESSION_ID}:prompt:msg-failed`
  const failedTurn = await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `turn-lifecycle:${failedTurnKey}`
    },
    {
      kind: 'turn',
      turnId: failedTurnKey,
      state: 'completed',
      outcome: 'failure',
      startedAt: NOW + 2000,
      completedAt: NOW + 2500,
      userItemId: failedUser.itemId
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:tool:tool-migrate`
    },
    {
      kind: 'tool-call',
      callId: 'tool-migrate',
      name: 'run_command',
      input: { cmd: 'pnpm migrate' },
      state: 'failed'
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: failedTurn.itemId } }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:diff:diff-migrate`
    },
    {
      kind: 'diff',
      path: 'db/schema.sql',
      patch: {
        head: '@@ -1 +1 @@\n+ALTER TABLE t ADD c INT;',
        byteLength: 36,
        digest: 'sha256:migrate-diff',
        truncated: false
      }
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: failedTurn.itemId } }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:approval:appr-migrate`
    },
    {
      kind: 'approval',
      title: 'Run pnpm migrate',
      detail: 'pnpm migrate',
      options: [{ id: 'allow', label: 'Allow once', intent: 'allow_once' }],
      resolution: {
        state: 'resolved',
        selectedOptionId: 'allow',
        resolvedBy: 'local',
        resolvedAt: NOW + 2100
      }
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: failedTurn.itemId } }
  )
  const cursorBefore = live.cursor()
  await live.close()

  // Transcript recorded a reply for the failed turn while Orca recorded none -> strict no-op.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check health', 1),
      agyReplyLine(1, 'Healthy.', 2),
      agyUserLine(2, 'Apply migration', 10),
      agyReplyLine(3, 'Migration failed midway.', 11)
    ],
    10
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'tool:read_file',
    'assistant:Healthy.',
    'user:Apply migration',
    'turn:failure',
    'tool:run_command',
    'diff:db/schema.sql',
    'approval:Run pnpm migrate'
  ])

  // Pure rewind in `agy -r` (fewer transcript turns) still tombstones the failed turn cleanly.
  await harness.writeTranscript(
    [agyUserLine(0, 'Check health', 1), agyReplyLine(1, 'Healthy.', 2)],
    20
  )
  await harness.refreshAtRest(reopened)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Check health',
    'turn:success',
    'tool:read_file',
    'assistant:Healthy.'
  ])
})

it('updates trailing imported-only turns on assistant drift while never classifying native items as imported-only even when sessionId equals providerSessionId', async () => {
  const sessionId = PROVIDER_SESSION_ID
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:reply:orphan-native`
    },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Native orphan reply' }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const cursorBefore = live.cursor()
  await live.close()

  // Same turn shape (null user + assistant) with differing assistant text must NOT tombstone the native item.
  await harness.writeTranscript([agyReplyLine(0, 'Different transcript reply', 1)], 10)
  const opened = await harness.openAtRest()
  expect(opened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(opened.journal))).toEqual([
    'assistant:Native orphan reply'
  ])

  // External continuation adds an imported-only turn, whose assistant reply later changes in agy -r.
  await harness.writeTranscript(
    [
      agyReplyLine(0, 'Different transcript reply', 1),
      agyUserLine(1, 'Imported follow-up', 10),
      agyReplyLine(2, 'Initial imported answer', 11)
    ],
    20
  )
  await harness.refreshAtRest(opened)
  expect(summarizeConversation(await harness.readItems(opened.journal))).toEqual([
    'assistant:Native orphan reply',
    'status:continued-outside',
    'user:Imported follow-up',
    'turn:',
    'assistant:Initial imported answer'
  ])

  await harness.writeTranscript(
    [
      agyReplyLine(0, 'Different transcript reply', 1),
      agyUserLine(1, 'Imported follow-up', 10),
      agyReplyLine(2, 'Updated imported answer', 15)
    ],
    30
  )
  await harness.refreshAtRest(opened)
  expect(summarizeConversation(await harness.readItems(opened.journal))).toEqual([
    'assistant:Native orphan reply',
    'status:continued-outside',
    'user:Imported follow-up',
    'turn:',
    'assistant:Updated imported answer'
  ])
})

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

it('preserves output-less unrecorded failures while rewinding output-bearing failures and genuine rewinds', async () => {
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
  await l0.close()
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

it('treats a trailing padded SYSTEM_MESSAGE type as unsettled during advance proof', async () => {
  const sessionId = 'session-70635-padded-system-message'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  const seeded = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Start',
    reply: 'Answer',
    turnIndex: 1
  })
  await live.close()

  const opened = await harness.openAtRest()
  const settlement = {
    generation: 'one',
    fence: 1,
    epoch: opened.journal.cursor().epoch,
    committedAt: NOW,
    turns: [
      {
        turnId: `p:${PROVIDER_SESSION_ID}:prompt:msg-1`,
        itemId: seeded.turnItem.itemId,
        userItemId: seeded.userItem.itemId
      }
    ]
  }
  const baseTranscript = [
    agyUserLine(0, 'Start', 1),
    agyReplyLine(1, 'Answer', 2),
    agyUserLine(2, 'Outside', 10),
    agyReplyLine(3, 'Terminal', 11)
  ]
  const paddedSystemLine = JSON.stringify({
    step_index: 4,
    source: 'SYSTEM',
    type: ' SYSTEM_MESSAGE ',
    status: 'DONE',
    created_at: at(12),
    content: 'Pending follow-up'
  })

  await harness.writeTranscript([...baseTranscript, paddedSystemLine], 12)
  expect(
    await proveAntigravityAdvance({
      record: harness.view,
      journal: opened.journal,
      logger: harness.logger,
      settlement
    })
  ).toBeUndefined()

  await harness.writeTranscript(
    [...baseTranscript, paddedSystemLine, agyReplyLine(5, 'Follow-up complete', 13)],
    20
  )
  expect(
    await proveAntigravityAdvance({
      record: harness.view,
      journal: opened.journal,
      logger: harness.logger,
      settlement
    })
  ).toBeTypeOf('function')
})
