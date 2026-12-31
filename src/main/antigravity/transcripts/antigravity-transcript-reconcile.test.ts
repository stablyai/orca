import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { openStructuredAgentSessionConversationJournal } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { prepareAntigravityImport } from '../../native-chat/agent-session-journal/history-import/journal-antigravity-import'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCancelledNativeTurn,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness as setupHarness,
  TEST_NOW as NOW,
  TEST_PROVIDER_SESSION_ID as PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { reconcileAntigravityTranscriptHistory } from './antigravity-transcript-reconcile'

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
const agyToolLine = (stepIndex: number, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'MODEL',
    type: 'GENERIC',
    status: 'DONE',
    created_at: at(seconds),
    content: 'tool output ignored by chat decoder'
  })
const agyFailedReplyLine = (stepIndex: number, text: string, seconds: number) =>
  JSON.stringify({ ...JSON.parse(agyReplyLine(stepIndex, text, seconds)), status: 'ERROR' })
const agyErrorLine = (stepIndex: number, error: string, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'SYSTEM',
    type: 'ERROR_MESSAGE',
    status: 'DONE',
    created_at: at(seconds),
    error
  })
const DISCARDED =
  'A response attempt was discarded because its combined reasoning and output exceeded the output token limit'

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
    if (item.body.kind === 'status') {
      return `status:${item.body.presentation ?? item.body.text}`
    }
    return `${item.body.kind}:${item.body.kind === 'turn' ? (item.body.outcome ?? '') : ''}`
  })
}

it('reconciles a rewound cancelled turn and post-rewind turns while preserving earlier native tool rows', async () => {
  const sessionId = 'session-57551-rewind-continue'
  const harness = await setupHarness(sessionId)

  // Step 1-2: Native Orca chat had a completed turn with a tool call, then a cancelled prompt.
  const live = await harness.openForWrite()
  const turn1 = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Inspect the layout',
    reply: 'Layout looks clean.',
    toolCall: { id: 'tool-1', name: 'read_file' },
    turnIndex: 1
  })
  await seedCancelledNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-2',
    prompt: 'Fix the half-typed',
    turnIndex: 2
  })
  // A kept-turn row written after Turn 2's opener has sequence > rewindStart and must survive.
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:tool:tool-late`
    },
    {
      kind: 'tool-call',
      callId: 'tool-late',
      name: 'grep_search',
      input: { query: 'sidebar' },
      state: 'completed'
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: turn1.turnItem.itemId } }
  )
  await live.close()

  // Step 3: User rewound the cancelled turn in `agy -r`, sent a revised prompt, and continued.
  await harness.writeTranscript([
    agyUserLine(0, 'Inspect the layout', 1),
    agyToolLine(1, 2),
    agyReplyLine(2, 'Layout looks clean.', 3),
    agyUserLine(3, 'Fix the sidebar scroll issue', 10),
    agyReplyLine(4, 'Fixed the sidebar scroll container.', 12),
    agyUserLine(5, 'Add a regression check', 20),
    agyReplyLine(6, 'Added and verified the check.', 22)
  ])

  // Step 4-5: Opening + at-rest refresh reconciles against transcript_full.jsonl.
  const reopened = await harness.openAtRest()
  const items = await harness.readItems(reopened.journal)
  expect(summarizeConversation(items)).toEqual([
    'user:Inspect the layout',
    'turn:success',
    'tool:read_file',
    'assistant:Layout looks clean.',
    'tool:grep_search',
    'status:continued-outside',
    'user:Fix the sidebar scroll issue',
    'turn:',
    'assistant:Fixed the sidebar scroll container.',
    'user:Add a regression check',
    'turn:',
    'assistant:Added and verified the check.'
  ])
})

it('preserves native turns on pure external continuation and stays idempotent on reopen', async () => {
  const sessionId = 'session-57551-pure-continuation'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Check build',
    reply: 'Build is green.',
    toolCall: { id: 'tool-build', name: 'run_command' },
    turnIndex: 1
  })
  await live.close()

  await harness.writeTranscript([
    agyUserLine(0, 'Check build', 1),
    agyReplyLine(1, 'Build is green.', 2),
    agyUserLine(2, 'Ship release notes', 10),
    agyReplyLine(3, 'Release notes drafted.', 12)
  ])

  const first = await harness.openAtRest()
  const firstSummary = summarizeConversation(await harness.readItems(first.journal))
  expect(firstSummary).toEqual([
    'user:Check build',
    'turn:success',
    'tool:run_command',
    'assistant:Build is green.',
    'status:continued-outside',
    'user:Ship release notes',
    'turn:',
    'assistant:Release notes drafted.'
  ])
  const cursorAfterFirst = first.journal.cursor()
  await first.journal.close()

  // Reopening again with no disk changes writes nothing and duplicates nothing.
  const second = await harness.openAtRest()
  expect(second.journal.cursor()).toEqual(cursorAfterFirst)
  expect(summarizeConversation(await harness.readItems(second.journal))).toEqual(firstSummary)
})

it('handles repeated external rewinds reusing step indexes and pure rewinds removing orphan dividers', async () => {
  const sessionId = 'session-57551-repeated-rewinds'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Turn one',
    reply: 'Answer one',
    turnIndex: 1
  })
  await live.close()

  // External continuation adds step 2 + step 3.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Turn one', 1),
      agyReplyLine(1, 'Answer one', 2),
      agyUserLine(2, 'Draft two', 10),
      agyReplyLine(3, 'Draft answer two', 11)
    ],
    10
  )

  const open1 = await harness.openAtRest()
  expect(summarizeConversation(await harness.readItems(open1.journal))).toEqual([
    'user:Turn one',
    'turn:success',
    'assistant:Answer one',
    'status:continued-outside',
    'user:Draft two',
    'turn:',
    'assistant:Draft answer two'
  ])

  // Second external rewind reuses step_index 2 and 3 with revised content on an already-open at-rest journal.
  const commits: number[] = []
  const stopObserving = open1.journal.observeCommits(() =>
    commits.push(open1.journal.cursor().sequence)
  )
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Turn one', 1),
      agyReplyLine(1, 'Answer one', 2),
      agyUserLine(2, 'Revised two', 20),
      agyReplyLine(3, 'Revised answer two', 21),
      agyUserLine(4, 'Turn three', 25),
      agyReplyLine(5, 'Answer three', 26)
    ],
    20
  )
  await harness.refreshAtRest(open1)
  expect(commits.length).toBeGreaterThan(0)
  expect(summarizeConversation(await harness.readItems(open1.journal))).toEqual([
    'user:Turn one',
    'turn:success',
    'assistant:Answer one',
    'status:continued-outside',
    'user:Revised two',
    'turn:',
    'assistant:Revised answer two',
    'user:Turn three',
    'turn:',
    'assistant:Answer three'
  ])

  // Pure rewind back to Turn one removes rewound turns AND the orphan continued-outside divider.
  await harness.writeTranscript(
    [agyUserLine(0, 'Turn one', 1), agyReplyLine(1, 'Answer one', 2)],
    30
  )
  await harness.refreshAtRest(open1)
  stopObserving()
  expect(summarizeConversation(await harness.readItems(open1.journal))).toEqual([
    'user:Turn one',
    'turn:success',
    'assistant:Answer one'
  ])
})

it('never deletes native turns from an empty, malformed, or compact-only transcript', async () => {
  const sessionId = 'session-57551-incomplete-guards'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'First prompt',
    reply: 'First reply',
    turnIndex: 1
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-2',
    prompt: 'Second prompt',
    reply: 'Second reply',
    turnIndex: 2
  })
  const cursorBefore = live.cursor()
  await live.close()

  // Empty transcript must not wipe history.
  await writeFile(harness.transcriptPath, '', 'utf8')
  const afterEmpty = await harness.openAtRest()
  expect(afterEmpty.journal.cursor()).toEqual(cursorBefore)
  await afterEmpty.journal.close()

  // Truncated/malformed trailing line or damaged USER_INPUT missing step_index must abort.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'First prompt', 1),
      agyReplyLine(1, 'First reply', 2),
      JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: 'Missing step index'
      }),
      agyReplyLine(3, 'Orphaned reply', 4)
    ],
    10
  )
  const afterDamaged = await harness.openAtRest()
  expect(afterDamaged.journal.cursor()).toEqual(cursorBefore)
  await afterDamaged.journal.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, 'First prompt', 1),
      agyReplyLine(1, 'First reply', 2),
      '{"step_index":2,"type":"USER_INPUT"'
    ],
    15
  )
  const afterMalformed = await harness.openAtRest()
  expect(afterMalformed.journal.cursor()).toEqual(cursorBefore)
  await afterMalformed.journal.close()

  // Compact transcript.jsonl cannot authorize deletions either.
  await unlink(harness.transcriptPath)
  await writeFile(
    join(harness.logsDir, 'transcript.jsonl'),
    `${[agyUserLine(0, 'First prompt', 1), agyReplyLine(1, 'First reply', 2)].join('\n')}\n`,
    'utf8'
  )
  const afterCompact = await harness.openAtRest()
  expect(afterCompact.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(afterCompact.journal))).toContain(
    'user:Second prompt'
  )
})

it('skips reconciliation while a pending Orca submission exists and protects pre-clear history', async () => {
  const sessionId = 'session-57551-guards'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-before-clear',
    prompt: 'Old context turn',
    reply: 'Old answer',
    turnIndex: 1
  })
  await live.write({
    kind: 'context-clear',
    boundary: {
      operationId: 'op-clear-1',
      afterFence: 1,
      clearedAt: NOW + 1500
    }
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-after-clear',
    prompt: 'New context turn',
    reply: 'New answer',
    turnIndex: 2
  })
  await live.close()

  // Transcript only has the post-clear conversation plus an external follow-up turn.
  await harness.writeTranscript([
    agyUserLine(0, 'New context turn', 10),
    agyReplyLine(1, 'New answer', 11),
    agyUserLine(2, 'External follow-up', 20),
    agyReplyLine(3, 'External reply', 21)
  ])

  const reopened = await harness.openAtRest()
  const afterClear = summarizeConversation(await harness.readItems(reopened.journal))
  expect(afterClear).toEqual([
    'user:Old context turn',
    'turn:success',
    'assistant:Old answer',
    'status:context-cleared',
    'user:New context turn',
    'turn:success',
    'assistant:New answer',
    'status:continued-outside',
    'user:External follow-up',
    'turn:',
    'assistant:External reply'
  ])

  // With a pending Orca submission in the journal, external transcript changes must not mutate it.
  await reopened.journal.appendSubmission({
    clientMessageId: 'msg-pending',
    fence: 1,
    origin: 'client',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Pending in Orca' }] },
    payloadFingerprint: 'fp-pending-1'
  })
  await harness.writeTranscript(
    [
      agyUserLine(0, 'New context turn', 10),
      agyReplyLine(1, 'New answer', 11),
      agyUserLine(2, 'Rewound externally while pending', 30),
      agyReplyLine(3, 'Should wait until pending settles', 31)
    ],
    40
  )
  const cursorWithPending = reopened.journal.cursor()
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorWithPending)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toContain(
    'user:Pending in Orca'
  )
})

it('protects prior-provider history across a harness switch when reconciling Antigravity turns', async () => {
  const sessionId = 'session-57551-provider-switch'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  const claudeUser = await live.appendItem(
    { provider: 'orca', clientMessageId: 'claude-msg-1' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Claude prompt' }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const claudeTurn = await live.appendItem(
    {
      provider: 'legacy',
      agent: 'claude',
      sessionId,
      recordId: 'turn-lifecycle:p:claude-sess-1:prompt:claude-msg-1'
    },
    {
      kind: 'turn',
      turnId: 'p:claude-sess-1:prompt:claude-msg-1',
      state: 'completed',
      outcome: 'success',
      startedAt: NOW,
      completedAt: NOW + 100,
      userItemId: claudeUser.itemId
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await live.appendItem(
    { provider: 'legacy', agent: 'claude', sessionId, recordId: 'item:claude-reply-1' },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Claude reply' }] },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: claudeTurn.itemId } }
  )
  await live.appendItem(
    { provider: 'legacy', agent: 'antigravity', sessionId, recordId: 'switch-1' },
    {
      kind: 'status',
      text: 'Switched to Antigravity',
      presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'agy-msg-1',
    prompt: 'Antigravity initial prompt',
    reply: 'Antigravity initial reply',
    turnIndex: 2
  })
  await live.close()

  // External agy rewind replaces Antigravity's turn while Claude's prior turn must remain intact.
  await harness.writeTranscript([
    agyUserLine(0, 'Antigravity revised prompt', 20),
    agyReplyLine(1, 'Antigravity revised reply', 22)
  ])

  const reopened = await harness.openAtRest()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Claude prompt',
    'turn:success',
    'assistant:Claude reply',
    `status:${AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION}`,
    'status:continued-outside',
    'user:Antigravity revised prompt',
    'turn:',
    'assistant:Antigravity revised reply'
  ])
})

it('refuses reconciliation while lease is live and discovers managed antigravity-acp transcripts once released', async () => {
  const sessionId = 'session-57551-acp-home-and-lease'
  const harness = await setupHarness(sessionId)
  await unlink(harness.transcriptPath).catch(() => {})
  const acpLogsDir = join(
    harness.geminiHome,
    'antigravity-acp',
    'brain',
    PROVIDER_SESSION_ID,
    '.system_generated',
    'logs'
  )
  await mkdir(acpLogsDir, { recursive: true })
  const acpTranscript = join(acpLogsDir, 'transcript_full.jsonl')

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Start task',
    reply: 'Started.',
    turnIndex: 1
  })
  const cursorBefore = live.cursor()
  await live.close()

  await writeFile(
    acpTranscript,
    `${[
      agyUserLine(0, 'Start task', 1),
      agyReplyLine(1, 'Started.', 2),
      agyUserLine(2, 'Continued in agy', 10),
      agyReplyLine(3, 'Finished in agy.', 11)
    ].join('\n')}\n`,
    'utf8'
  )

  // Cold open alone must NOT reconcile or block ordinary reads behind filesystem work.
  const coldOnly = (
    await openStructuredAgentSessionConversationJournal(
      {
        journalDatabase: harness.journalDatabase,
        logger: harness.logger,
        agents: harness.agents,
        store: harness.store
      },
      harness.view
    )
  ).session
  expect(coldOnly.journal.cursor()).toEqual(cursorBefore)
  await coldOnly.journal.close()

  const liveLeaseRecord = {
    ...harness.record,
    lease: {
      ...harness.record.lease,
      claimStatus: 'live' as const,
      ownerProcess: { pid: 999999, hostId: 'local', processStartTimeMs: NOW, spawnToken: 'spawn-1' }
    }
  }
  const liveLeaseView = agentSessionConversationView(liveLeaseRecord)
  const openedWhileLive = await harness.openAtRest(liveLeaseView)
  expect(openedWhileLive.journal.cursor()).toEqual(cursorBefore)
  await openedWhileLive.journal.close()

  // Once the lease is released, refresh discovers antigravity-acp transcript and reconciles.
  const reopened = await harness.openAtRest()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Start task',
    'turn:success',
    'assistant:Started.',
    'status:continued-outside',
    'user:Continued in agy',
    'turn:',
    'assistant:Finished in agy.'
  ])
})

it('removes only the streamed draft agy discarded, also when the discard arrives after a cached read', async () => {
  const sessionId = 'session-98255-streamed-draft'
  const harness = await setupHarness(sessionId)
  const live = await harness.openForWrite()
  const seeded = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Pick a colour',
    reply: 'Looking.',
    toolCall: { id: 'tool-1', name: 'read_file' },
    turnIndex: 1
  })
  for (const [step, text] of [
    [3, 'Blue'],
    [5, 'Blue']
  ] as const) {
    await live.appendItem(
      {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId,
        recordId: `item:p:${PROVIDER_SESSION_ID}:${PROVIDER_SESSION_ID}/message%3A%5B%22step-${step}%22%2C%22assistant%22%5D`
      },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: seeded.turnItem.itemId } }
    )
  }
  await live.close()

  const beforeDiscard = [
    agyUserLine(0, 'Pick a colour', 1),
    agyReplyLine(1, 'Looking.', 2),
    agyToolLine(2, 3),
    agyFailedReplyLine(3, 'Blue', 4)
  ]
  await harness.writeTranscript(beforeDiscard)
  const opened = await harness.openAtRest()
  expect(await harness.readItems(opened.journal)).toHaveLength(6)

  const finished = [...beforeDiscard, agyErrorLine(4, DISCARDED, 5), agyReplyLine(5, 'Blue', 6)]
  await harness.writeTranscript(finished, 10)
  await harness.refreshAtRest(opened)
  const expected = [
    'user:Pick a colour',
    'turn:success',
    'tool:read_file',
    'assistant:Looking.',
    'assistant:Blue'
  ]
  const items = await harness.readItems(opened.journal)
  expect(summarizeConversation(items)).toEqual(expected)
  expect(items.some((item) => item.itemId.includes('step-3'))).toBe(false)

  const settled = opened.journal.cursor()
  await harness.writeTranscript(finished, 20)
  await harness.refreshAtRest(opened)
  expect(opened.journal.cursor()).toEqual(settled)
})

it('imports a retried reply without the draft agy discarded and keeps other failed replies', async () => {
  const harness = await setupHarness('session-98255-import')
  await harness.writeTranscript([
    agyUserLine(0, 'Pick a colour', 1),
    agyReplyLine(1, 'Looking.', 2),
    agyFailedReplyLine(2, 'B', 3),
    agyFailedReplyLine(2, 'Bl', 3),
    agyErrorLine(3, DISCARDED, 4),
    agyReplyLine(4, 'Blue', 5),
    agyUserLine(5, 'And another', 6),
    agyFailedReplyLine(6, 'Partial', 7),
    agyErrorLine(7, 'API error (attempt 1): unavailable', 8),
    agyFailedReplyLine(8, '', 9),
    agyErrorLine(9, DISCARDED, 10),
    agyFailedReplyLine(10, 'Red so far', 11)
  ])
  const imported = await prepareAntigravityImport(
    PROVIDER_SESSION_ID,
    { filePath: harness.transcriptPath },
    LEGACY_IMPORT_BLOCK_LIMITS,
    1024 * 1024
  )
  const texts = (items: readonly { body: AgentJournalRenderItem['body'] }[]) =>
    items.flatMap(({ body }) =>
      body.kind === 'message'
        ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
        : []
    )
  const expected = ['Pick a colour', 'Looking.', 'Blue', 'And another', 'Partial', 'Red so far']
  expect(imported.ok && texts(imported.items)).toEqual(expected)

  // Catching up an empty chat from the same transcript gives the same history.
  const opened = await harness.openAtRest()
  expect(texts(await harness.readItems(opened.journal))).toEqual(expected)
})

it('drops an imported draft and still adds later turns from a compact transcript', async () => {
  const harness = await setupHarness('session-98255-imported-draft')
  const retried = (discard: readonly string[]) => [
    agyUserLine(0, 'Q1', 1),
    agyReplyLine(1, 'A1', 2),
    agyUserLine(2, 'Q2', 3),
    agyFailedReplyLine(3, 'Draft', 4),
    ...discard,
    agyReplyLine(5, 'Final', 6)
  ]
  await harness.writeTranscript(retried([]))
  const opened = await harness.openAtRest()
  expect(summarizeConversation(await harness.readItems(opened.journal))).toContain(
    'assistant:Draft'
  )

  await unlink(harness.transcriptPath)
  await writeFile(
    join(harness.logsDir, 'transcript.jsonl'),
    `${[
      ...retried([agyErrorLine(4, DISCARDED, 5)]),
      agyUserLine(6, 'Q3', 7),
      agyReplyLine(7, 'A3', 8)
    ].join('\n')}\n`,
    'utf8'
  )
  await harness.refreshAtRest(opened)
  const messages = summarizeConversation(await harness.readItems(opened.journal)).filter(
    (row) => !row.startsWith('turn:')
  )
  expect(messages).toEqual([
    'user:Q1',
    'assistant:A1',
    'user:Q2',
    'assistant:Final',
    'user:Q3',
    'assistant:A3'
  ])
})

it('keeps a streamed draft agy discarded without a saved replacement', async () => {
  const sessionId = 'session-98255-draft-only'
  const harness = await setupHarness(sessionId)
  const live = await harness.openForWrite()
  const appendDraft = (text: string, turnItemId: string, step: number) =>
    live.appendItem(
      {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId,
        recordId: `item:p:${PROVIDER_SESSION_ID}:${PROVIDER_SESSION_ID}/message%3A%5B%22step-${step}%22%2C%22assistant%22%5D`
      },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { fence: 1, turnScope: { kind: 'turn', turnItemId } }
    )
  const neverReplaced = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Q1',
    reply: 'Looking.',
    turnIndex: 1
  })
  await appendDraft('Draft 1', neverReplaced.turnItem.itemId, 2)
  const replacementNotSaved = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-2',
    prompt: 'Q2',
    reply: 'Checking.',
    turnIndex: 2
  })
  await appendDraft('Draft 2', replacementNotSaved.turnItem.itemId, 6)
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript([
    agyUserLine(0, 'Q1', 1),
    agyReplyLine(1, 'Looking.', 2),
    agyFailedReplyLine(2, 'Draft 1', 3),
    agyErrorLine(3, DISCARDED, 4),
    agyUserLine(4, 'Q2', 5),
    agyReplyLine(5, 'Checking.', 6),
    agyFailedReplyLine(6, 'Draft 2', 7),
    agyErrorLine(7, DISCARDED, 8),
    agyReplyLine(8, 'Final', 9)
  ])
  const opened = await harness.openAtRest()
  expect(opened.journal.cursor()).toEqual(cursorBefore)
})

it('rethrows expected session-authority aborts without logging import-skipped or storing a cooldown', async () => {
  const sessionId = 'session-reconcile-child-active'
  const harness = await setupHarness(sessionId)
  await harness.writeTranscript([agyUserLine(0, 'Outside turn', 1), agyReplyLine(1, 'Done.', 2)])
  const opened = (
    await openStructuredAgentSessionConversationJournal(
      { journalDatabase: harness.journalDatabase, logger: harness.logger, store: harness.store },
      harness.view
    )
  ).session

  const { logger, entries } = recordingStructuredAgentSessionLogger()
  let checks = 0
  const assertCurrent = () => {
    if (++checks >= 2) {
      throw new Error('session-child-active')
    }
  }

  try {
    await expect(
      reconcileAntigravityTranscriptHistory({
        record: harness.view,
        journal: opened.journal,
        logger,
        assertCurrent
      })
    ).rejects.toThrow('session-child-active')

    expect(entries).toEqual([])

    // No cooldown was stored, so a subsequent at-rest reconcile imports the turn immediately.
    await reconcileAntigravityTranscriptHistory({
      record: harness.view,
      journal: opened.journal,
      logger,
      assertCurrent: () => {}
    })
    expect(
      summarizeConversation(await harness.readItems(opened.journal)).filter(
        (row) => !row.startsWith('turn:')
      )
    ).toEqual(['user:Outside turn', 'assistant:Done.'])
  } finally {
    await opened.journal.close()
  }
})
