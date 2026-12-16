import { afterEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCancelledNativeTurn,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness as setupHarness,
  TEST_NOW as NOW,
  TEST_PROVIDER_SESSION_ID as PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'

const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString()
const agyUserLine = (stepIndex: number, text: string, seconds?: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: seconds === undefined ? undefined : at(seconds),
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

async function seedFailedMigration(
  live: Parameters<typeof seedCompletedNativeTurn>[0],
  sessionId: string,
  clientMessageId = 'msg-failed'
) {
  const failedUser = await live.appendItem(
    { provider: 'orca', clientMessageId },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Apply migration' }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const failedTurnKey = `p:${PROVIDER_SESSION_ID}:prompt:${clientMessageId}`
  return live.appendItem(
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
}

it('retains repeated identical replies and native tools when agy omitted the failed attempts', async () => {
  const sessionId = 'session-failed-first-attempt'
  const harness = await setupHarness(sessionId)
  const live = await harness.openForWrite()
  await seedFailedMigration(live, sessionId)
  await seedFailedMigration(live, sessionId, 'msg-failed-again')
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'retry',
    prompt: 'Apply migration',
    reply: 'Migration complete.',
    toolCall: { id: 'native-migration', name: 'run_command' },
    turnIndex: 3
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'again',
    prompt: 'Apply migration',
    reply: 'Migration complete.',
    toolCall: { id: 'native-verify', name: 'verify' },
    turnIndex: 6
  })
  await live.close()
  const recorded = [
    agyUserLine(0, 'Apply migration', 3),
    agyReplyLine(1, 'Migration complete.', 3.4),
    agyUserLine(2, 'Apply migration', 6),
    agyReplyLine(3, 'Migration complete.', 6.4)
  ]
  await harness.writeTranscript(recorded, 10)
  const reopened = await harness.openAtRest()
  const retained = [
    'user:Apply migration',
    'turn:failure',
    'user:Apply migration',
    'turn:failure',
    'user:Apply migration',
    'turn:success',
    'tool:run_command',
    'assistant:Migration complete.',
    'user:Apply migration',
    'turn:success',
    'tool:verify',
    'assistant:Migration complete.'
  ]
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual(retained)
  const withExternalRepeat = (reply: string) => [
    ...recorded,
    agyUserLine(4, 'Apply migration', 12),
    agyReplyLine(5, reply, 13),
    agyUserLine(6, 'Check database', 14),
    agyReplyLine(7, 'Verified.', 15)
  ]
  await harness.writeTranscript(withExternalRepeat('External reply.'), 20)
  await harness.refreshAtRest(reopened)
  const imported = await harness.readItems(reopened.journal)
  expect(summarizeConversation(imported)).toEqual([
    ...retained,
    'status:continued-outside',
    'user:Apply migration',
    'turn:',
    'assistant:External reply.',
    'user:Check database',
    'turn:',
    'assistant:Verified.'
  ])
  await seedCompletedNativeTurn(reopened.journal, {
    sessionId,
    clientMessageId: 'latest',
    prompt: 'Check schema',
    reply: 'Schema verified.',
    toolCall: { id: 'native-schema', name: 'schema' },
    turnIndex: 16
  })
  const beforeEdit = await harness.readItems(reopened.journal)
  await harness.writeTranscript(
    [
      ...withExternalRepeat('Edited reply.'),
      agyUserLine(8, 'Check schema'),
      agyReplyLine(9, 'Schema verified.', 16.4)
    ],
    30
  )
  await harness.refreshAtRest(reopened)
  const refreshed = await harness.readItems(reopened.journal)
  expect(summarizeConversation(refreshed).at(-8)).toBe('assistant:Edited reply.')
  expect(refreshed.slice(-7)).toEqual(beforeEdit.slice(-7))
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
  const failedTurn = await seedFailedMigration(live, sessionId)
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
