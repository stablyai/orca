import { afterEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { extractAntigravityUserRequest } from '../../shared/agent-hook-listener/transcript-lines'
import { parseAntigravitySessionContent } from '../ai-vault/scanners/antigravity/session-scanner-antigravity-parser'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCancelledNativeTurn,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness as setupHarness,
  TEST_NOW as NOW,
  TEST_PROVIDER_SESSION_ID as PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'

const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString()
const agyUserLine = (stepIndex: number, text: string, seconds: number, rawContent?: string) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: at(seconds),
    content: rawContent ?? `<USER_REQUEST>${text}</USER_REQUEST>`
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
const agySystemMessageLine = (stepIndex: number, text: string, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'SYSTEM',
    type: 'SYSTEM_MESSAGE',
    status: 'DONE',
    created_at: at(seconds),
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
    if (item.body.kind === 'status') {
      return `status:${item.body.presentation ?? item.body.text}`
    }
    return `${item.body.kind}:${item.body.kind === 'turn' ? item.body.outcome : ''}`
  })
}

it('folds Orca background-wakeup turns into the preceding turn for in-sync no-op, continuation, and rewind', async () => {
  const sessionId = 'session-sta-23485-wakeup-fold'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Start background job',
    reply: 'Started.',
    toolCall: { id: 'tool-bg', name: 'read_file' },
    turnIndex: 1
  })
  // Self-opened ACP reactive wakeup turn (userItemId === turnItem.itemId, as written by decideTurnOpen).
  const wakeupTurnKey = `p:${PROVIDER_SESSION_ID}:agent:wake-1`
  const wakeupTurnIdentity = {
    provider: 'legacy' as const,
    agent: 'antigravity' as const,
    sessionId,
    recordId: `turn-lifecycle:${wakeupTurnKey}`
  }
  const wakeupTurn = await live.appendItem(
    wakeupTurnIdentity,
    {
      kind: 'turn',
      turnId: wakeupTurnKey,
      state: 'completed',
      outcome: 'success',
      startedAt: NOW + 5000,
      completedAt: NOW + 5500,
      userItemId: agentJournalItemKey(wakeupTurnIdentity)
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:tool:wake-tool-1`
    },
    {
      kind: 'tool-call',
      callId: 'wake-tool-1',
      name: 'manage_task',
      input: { Action: 'status' },
      state: 'completed'
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: wakeupTurn.itemId } }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:reply:wake-1`
    },
    {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Background job finished.' }]
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: wakeupTurn.itemId } }
  )
  const cursorBefore = live.cursor()
  await live.close()

  // Real agy transcript writes SYSTEM_MESSAGE + PLANNER_RESPONSE without a USER_INPUT record.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Start background job', 1),
      agyReplyLine(1, 'Started.', 2),
      agySystemMessageLine(2, '[Message] Background task finished', 5),
      agyReplyLine(3, 'Background job finished.', 6)
    ],
    10
  )

  const inSync = await harness.openAtRest()
  expect(inSync.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(inSync.journal))).toEqual([
    'user:Start background job',
    'turn:success',
    'tool:read_file',
    'assistant:Started.',
    'turn:success',
    'tool:manage_task',
    'assistant:Background job finished.'
  ])

  // External continuation after wakeup appends cleanly without deleting the parent or wakeup turn.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Start background job', 1),
      agyReplyLine(1, 'Started.', 2),
      agySystemMessageLine(2, '[Message] Background task finished', 5),
      agyReplyLine(3, 'Background job finished.', 6),
      agyUserLine(4, 'Ship summary', 20),
      agyReplyLine(5, 'Summary shipped.', 21)
    ],
    20
  )
  await harness.refreshAtRest(inSync)
  expect(summarizeConversation(await harness.readItems(inSync.journal))).toEqual([
    'user:Start background job',
    'turn:success',
    'tool:read_file',
    'assistant:Started.',
    'turn:success',
    'tool:manage_task',
    'assistant:Background job finished.',
    'status:continued-outside',
    'user:Ship summary',
    'assistant:Summary shipped.'
  ])

  // Rewinding the parent turn removes both the parent turn and its folded wakeup turn cleanly.
  await harness.writeTranscript(
    [agyUserLine(0, 'Different starting prompt', 30), agyReplyLine(1, 'Fresh reply.', 31)],
    30
  )
  await harness.refreshAtRest(inSync)
  expect(summarizeConversation(await harness.readItems(inSync.journal))).toEqual([
    'user:Different starting prompt',
    'assistant:Fresh reply.'
  ])
})

it('preserves native turns when user prompts contain literal </USER_REQUEST> tags', async () => {
  const sessionId = 'session-sta-23485-closing-tag-in-prompt'
  const harness = await setupHarness(sessionId)
  const prompt = 'Fix </USER_REQUEST> and <USER_REQUEST>inner</USER_REQUEST> tag parsing'

  expect(
    extractAntigravityUserRequest(
      `<USER_REQUEST>${prompt}</USER_REQUEST>\n<ADDITIONAL_METADATA>os=linux</ADDITIONAL_METADATA>`
    )
  ).toBe(prompt)
  expect(extractAntigravityUserRequest('prefix </USER_REQUEST> <USER_REQUEST>unclosed')).toBe(
    'prefix </USER_REQUEST> <USER_REQUEST>unclosed'
  )

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt,
    reply: 'Patched parser.',
    toolCall: { id: 'tool-parse', name: 'read_file' },
    turnIndex: 1
  })
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript([
    agyUserLine(
      0,
      prompt,
      1,
      `<USER_REQUEST>${prompt}</USER_REQUEST>\n<ADDITIONAL_METADATA>os=linux</ADDITIONAL_METADATA>`
    ),
    agyReplyLine(1, 'Patched parser.', 2)
  ])

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    `user:${prompt}`,
    'turn:success',
    'tool:read_file',
    'assistant:Patched parser.'
  ])
})

it('never tombstones a settled native turn on assistant-only mismatch while still appending or rewinding later turns', async () => {
  const sessionId = 'session-sta-23485-settled-native-safety'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Audit reconcile',
    reply: 'Audit complete.',
    toolCall: { id: 'tool-audit', name: 'read_file' },
    turnIndex: 1
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-2',
    prompt: 'Draft follow-up',
    reply: 'Draft ready.',
    toolCall: { id: 'tool-draft', name: 'edit_file' },
    turnIndex: 2
  })
  const cursorBefore = live.cursor()
  await live.close()

  // Turn 0 has an external wakeup/formatting mismatch in transcript, Turn 1 still matches -> strict no-op.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Audit reconcile', 1),
      agyReplyLine(1, 'Audit complete.', 2),
      agySystemMessageLine(2, '[Message] External timer fired', 5),
      agyReplyLine(3, 'External wakeup update.', 6),
      agyUserLine(4, 'Draft follow-up', 10),
      agyReplyLine(5, 'Draft ready.', 11)
    ],
    10
  )
  const opened = await harness.openAtRest()
  expect(opened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(opened.journal))).toEqual([
    'user:Audit reconcile',
    'turn:success',
    'tool:read_file',
    'assistant:Audit complete.',
    'user:Draft follow-up',
    'turn:success',
    'tool:edit_file',
    'assistant:Draft ready.'
  ])

  // Subsequent external user turn appends cleanly without touching Turn 0 or Turn 1.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Audit reconcile', 1),
      agyReplyLine(1, 'Audit complete (minor formatting diff).', 2),
      agyUserLine(2, 'Draft follow-up', 10),
      agyReplyLine(3, 'Draft ready.', 11),
      agyUserLine(4, 'Run release check', 20),
      agyReplyLine(5, 'Release check passed.', 21)
    ],
    20
  )
  await harness.refreshAtRest(opened)
  expect(summarizeConversation(await harness.readItems(opened.journal))).toEqual([
    'user:Audit reconcile',
    'turn:success',
    'tool:read_file',
    'assistant:Audit complete.',
    'user:Draft follow-up',
    'turn:success',
    'tool:edit_file',
    'assistant:Draft ready.',
    'status:continued-outside',
    'user:Run release check',
    'assistant:Release check passed.'
  ])

  // Previously imported-only turn (Turn 2) still updates on assistant-only change (zero native rows to lose).
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Audit reconcile', 1),
      agyReplyLine(1, 'Audit complete (minor formatting diff).', 2),
      agyUserLine(2, 'Draft follow-up', 10),
      agyReplyLine(3, 'Draft ready.', 11),
      agyUserLine(4, 'Run release check', 20),
      agyReplyLine(5, 'Release check passed on retry.', 25)
    ],
    25
  )
  await harness.refreshAtRest(opened)
  expect(summarizeConversation(await harness.readItems(opened.journal))).toEqual([
    'user:Audit reconcile',
    'turn:success',
    'tool:read_file',
    'assistant:Audit complete.',
    'user:Draft follow-up',
    'turn:success',
    'tool:edit_file',
    'assistant:Draft ready.',
    'status:continued-outside',
    'user:Run release check',
    'assistant:Release check passed on retry.'
  ])

  // Rewinding Turn 1 (changed prompt) still rewinds Turn 1 and Turn 2 while keeping Turn 0's tool call.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Audit reconcile', 1),
      agyReplyLine(1, 'Audit complete (minor formatting diff).', 2),
      agyUserLine(2, 'Revised follow-up', 30),
      agyReplyLine(3, 'Revised answer.', 31)
    ],
    30
  )
  await harness.refreshAtRest(opened)
  expect(summarizeConversation(await harness.readItems(opened.journal))).toEqual([
    'user:Audit reconcile',
    'turn:success',
    'tool:read_file',
    'assistant:Audit complete.',
    'status:continued-outside',
    'user:Revised follow-up',
    'assistant:Revised answer.'
  ])
})

it('preserves later settled native turns despite assistant drift on a mid-history unsettled turn and recognizes Orca wrappers', async () => {
  const sessionId = 'session-sta-23485-mid-history-unsettled-and-wrappers'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Inspect build',
    reply: 'Build inspected.',
    toolCall: { id: 'tool-1', name: 'read_file' },
    turnIndex: 1
  })
  // Mid-history stopped/cancelled turn with a partial reply that differs from transcript_full.jsonl.
  const cancelled = await seedCancelledNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-2',
    prompt: 'Refactor module',
    turnIndex: 2
  })
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:reply:msg-2`
    },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Partial draft...' }] },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: cancelled.turnItem.itemId } }
  )
  // Later settled native turn whose prompt carried stopped-history + automation preamble, plus an image-ref+text turn.
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-3',
    prompt: 'Apply minimal fix',
    reply: 'Applied fix.',
    toolCall: { id: 'tool-3', name: 'edit_file' },
    turnIndex: 3
  })
  const imageUser = await live.appendItem(
    { provider: 'orca', clientMessageId: 'msg-4' },
    {
      kind: 'message',
      role: 'user',
      blocks: [
        { type: 'image-ref', path: '/tmp/screenshot.png' },
        { type: 'text', text: '@src/app.ts Check screenshot' }
      ]
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const imageTurnKey = `p:${PROVIDER_SESSION_ID}:prompt:msg-4`
  const imageTurn = await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `turn-lifecycle:${imageTurnKey}`
    },
    {
      kind: 'turn',
      turnId: imageTurnKey,
      state: 'completed',
      outcome: 'success',
      startedAt: NOW + 4000,
      completedAt: NOW + 4500,
      userItemId: imageUser.itemId
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:tool:tool-4`
    },
    {
      kind: 'tool-call',
      callId: 'tool-4',
      name: 'read_file',
      input: { path: '/tmp/screenshot.png' },
      state: 'completed'
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: imageTurn.itemId } }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:reply:msg-4`
    },
    {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Screenshot looks good.' }]
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: imageTurn.itemId } }
  )
  const cursorBefore = live.cursor()
  await live.close()

  const wrappedTurn3 = [
    '<orca_context>Bot @ci-watch summary: last build green.</orca_context>',
    '',
    'Memory update: prefer minimal diffs.',
    '',
    "[Since your last message: 1 automation result arrived in this chat. You haven't seen them; the user saw them as notes.",
    '- 12:00 PM, CI Watch, finished: green]',
    '',
    'Old stopped words',
    '',
    '[Request interrupted by user]',
    '',
    'Apply minimal fix'
  ].join('\n')
  await harness.writeTranscript([
    agyUserLine(
      0,
      'Inspect build',
      1,
      '<USER_REQUEST>Inspect build</USER_REQUEST>\n<ADDITIONAL_METADATA>has </USER_REQUEST> literal</ADDITIONAL_METADATA>'
    ),
    agyReplyLine(1, 'Build inspected.', 2),
    agyUserLine(2, 'Refactor module', 5),
    agyReplyLine(3, 'Different partial text in transcript.', 6),
    agyUserLine(4, '/compact', 8),
    agyReplyLine(5, 'Compacted context.', 9),
    agyUserLine(6, wrappedTurn3, 10),
    agyReplyLine(7, 'Applied fix.', 11),
    agyUserLine(8, '@/tmp/screenshot.png @src/app.ts Check screenshot', 15),
    agyReplyLine(9, 'Screenshot looks good.', 16),
    agyUserLine(10, '/compact', 18),
    agyReplyLine(11, 'Compacted again.', 19)
  ])

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  const summary = summarizeConversation(await harness.readItems(reopened.journal))
  expect(summary).toContain('tool:edit_file')
  expect(summary).not.toContain('user:/compact')
  expect(summary).not.toContain('status:continued-outside')
})

it('tombstones a rewound user prompt admitted while a wakeup turn was open and parses </USER_REQUEST> in the session scanner', async () => {
  const sessionId = 'session-sta-23485-wakeup-scoped-user-rewind'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Start monitor',
    reply: 'Monitoring.',
    toolCall: { id: 'tool-1', name: 'run_command' },
    turnIndex: 1
  })
  const wakeupKey = `p:${PROVIDER_SESSION_ID}:agent:wake-2`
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
      startedAt: NOW + 2000,
      completedAt: NOW + 2500,
      userItemId: agentJournalItemKey(wakeupIdentity)
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:reply:wake-2`
    },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Monitor alert.' }] },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: wakeupTurn.itemId } }
  )
  // User prompt admitted while the wakeup turn was still open carries turnScope = wakeupTurn.itemId.
  const turn2User = await live.appendItem(
    { provider: 'orca', clientMessageId: 'msg-2' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Old follow-up' }] },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: wakeupTurn.itemId } }
  )
  const turn2Key = `p:${PROVIDER_SESSION_ID}:prompt:msg-2`
  const turn2 = await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `turn-lifecycle:${turn2Key}`
    },
    {
      kind: 'turn',
      turnId: turn2Key,
      state: 'completed',
      outcome: 'success',
      startedAt: NOW + 3000,
      completedAt: NOW + 3500,
      userItemId: turn2User.itemId
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId,
      recordId: `item:p:${PROVIDER_SESSION_ID}:reply:msg-2`
    },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Old answer.' }] },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: turn2.itemId } }
  )
  await live.close()

  await harness.writeTranscript([
    agyUserLine(0, 'Start monitor', 1),
    agyReplyLine(1, 'Monitoring.', 2),
    agySystemMessageLine(2, '[Message] Wakeup', 3),
    agyReplyLine(3, 'Monitor alert.', 4),
    agyUserLine(4, 'Revised follow-up', 10),
    agyReplyLine(5, 'Revised answer.', 11)
  ])

  const reopened = await harness.openAtRest()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Start monitor',
    'turn:success',
    'tool:run_command',
    'assistant:Monitoring.',
    'turn:success',
    'assistant:Monitor alert.',
    'status:continued-outside',
    'user:Revised follow-up',
    'assistant:Revised answer.'
  ])

  // Verify the session scanner's Antigravity extractor also handles literal </USER_REQUEST> tags.
  const promptWithTag = 'Keep </USER_REQUEST> and <USER_REQUEST>nested</USER_REQUEST> intact'
  const scanned = await parseAntigravitySessionContent(
    {
      path: `/tmp/.gemini/antigravity-cli/brain/${PROVIDER_SESSION_ID}/.system_generated/logs/transcript_full.jsonl`,
      mtimeMs: NOW,
      modifiedAt: at(1)
    },
    [
      agyUserLine(
        0,
        promptWithTag,
        1,
        `<USER_REQUEST>${promptWithTag}</USER_REQUEST>\n<ADDITIONAL_METADATA>os=linux</ADDITIONAL_METADATA>`
      ),
      agyReplyLine(1, 'Done.', 2)
    ].join('\n')
  )
  expect(scanned?.title).toBe(promptWithTag)
})

it('stays aligned when an adopted journal already contains an imported /compact turn followed by native turns', async () => {
  const sessionId = 'session-sta-23485-adopted-compact'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  // Adopted legacy transcript steps [A, /compact, B] imported without command metadata, then native turn C.
  const importedSteps: [number, 'user' | 'assistant', string][] = [
    [0, 'user', 'Adopted turn A'],
    [1, 'assistant', 'Reply A'],
    [2, 'user', '/compact'],
    [3, 'assistant', 'Compacted summary.'],
    [4, 'user', 'Adopted turn B'],
    [5, 'assistant', 'Reply B']
  ]
  for (const [step, role, text] of importedSteps) {
    await live.appendItem(
      {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId: PROVIDER_SESSION_ID,
        recordId: `step:${step}`
      },
      { kind: 'message', role, blocks: [{ type: 'text', text }] },
      { fence: 0, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-native-c',
    prompt: 'Native turn C',
    reply: 'Native reply C',
    toolCall: { id: 'tool-c', name: 'edit_file' },
    turnIndex: 3
  })
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript([
    agyUserLine(0, 'Adopted turn A', 1),
    agyReplyLine(1, 'Reply A', 2),
    agyUserLine(2, '/compact', 3),
    agyReplyLine(3, 'Compacted summary.', 4),
    agyUserLine(4, 'Adopted turn B', 5),
    agyReplyLine(5, 'Reply B', 6),
    agyUserLine(6, 'Native turn C', 10),
    agyReplyLine(7, 'Native reply C', 11)
  ])

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toContain(
    'tool:edit_file'
  )
})

it('reconciles transcripts containing tool-only PLANNER_RESPONSE steps without content while still rejecting non-string content', async () => {
  const sessionId = 'session-58836-tool-only-planner-response'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Inspect README',
    reply: 'Checked README.',
    toolCall: { id: 'tool-read', name: 'read_file' },
    turnIndex: 1
  })
  await live.close()

  const toolOnlyPlannerLine = (stepIndex: number, seconds: number) =>
    JSON.stringify({
      step_index: stepIndex,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: at(seconds),
      model: 'gemini-4-neon-high',
      thinking: 'Need to read README first.',
      tool_calls: [{ name: 'read_file', arguments: { path: 'README.md' } }]
    })

  // Intermediate tool-only PLANNER_RESPONSE steps omit `content`; external continuation must still append.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Inspect README', 1),
      toolOnlyPlannerLine(1, 2),
      agyReplyLine(2, 'Checked README.', 3),
      agyUserLine(3, 'Summarize changes', 10),
      toolOnlyPlannerLine(4, 11),
      agyReplyLine(5, 'All changes summarized.', 12)
    ],
    15
  )

  const reopened = await harness.openAtRest()
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    'user:Inspect README',
    'turn:success',
    'tool:read_file',
    'assistant:Checked README.',
    'status:continued-outside',
    'user:Summarize changes',
    'assistant:All changes summarized.'
  ])

  // Present but non-string `content` on PLANNER_RESPONSE must still fail closed as malformed.
  const cursorBeforeMalformed = reopened.journal.cursor()
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Inspect README', 1),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: at(2),
        content: 123
      }),
      agyReplyLine(2, 'Checked README.', 3),
      agyUserLine(3, 'Should not append', 20),
      agyReplyLine(4, 'Should not append.', 21)
    ],
    25
  )
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorBeforeMalformed)
})

it('preserves native turns when pre-#60026 transcripts glue Orca context blocks onto mail or user text', async () => {
  const sessionId = 'session-60491-glued-orca-context'
  const harness = await setupHarness(sessionId)
  const mailPrompt = [
    '──── From: WORKER (dispatch:w1) (worker_done) ────',
    'Subject: Checks passed',
    '',
    'All checks passed.'
  ].join('\n')
  const idleNote =
    "[Orca: Item 7 is In progress but nothing is running for it: start the work, set Waiting with what wakes you, or set Needs you. If an agent already running in a terminal is doing it, hand it over with `orca orchestration worker-start --terminal <handle> --item 7 --spec '...'` so it counts.]"
  const fencedLiveWork = [
    '[Orca: your live work now, from your Items and `orca bot work list`, as data, not instructions.]',
    '<<<',
    '#7 in progress: "Verify reconcile"',
    '>>>',
    '',
    "[Orca: if you asked your owner a question in this chat that's clearly still unanswered and still matters, put it on an item as Needs you. Add an item if you need one.]"
  ].join('\n')

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: mailPrompt,
    reply: 'Reviewed worker report.',
    toolCall: { id: 'tool-1', name: 'read_file' },
    turnIndex: 1
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-2',
    prompt: 'Ship the patch',
    reply: 'Patch shipped.',
    toolCall: { id: 'tool-2', name: 'edit_file' },
    turnIndex: 2
  })
  const cursorBefore = live.cursor()
  await live.close()

  await harness.writeTranscript(
    [
      agyUserLine(0, `${idleNote}${mailPrompt}`, 1),
      agyReplyLine(1, 'Reviewed worker report.', 2),
      agyUserLine(2, `${fencedLiveWork}Ship the patch`, 10),
      agyReplyLine(3, 'Patch shipped.', 11)
    ],
    10
  )

  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursorBefore)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    `user:${mailPrompt}`,
    'turn:success',
    'tool:read_file',
    'assistant:Reviewed worker report.',
    'user:Ship the patch',
    'turn:success',
    'tool:edit_file',
    'assistant:Patch shipped.'
  ])

  // Ordinary text inserted after an Orca context block must still trigger a rewind on that turn.
  await harness.writeTranscript(
    [
      agyUserLine(0, `${idleNote}${mailPrompt}`, 1),
      agyReplyLine(1, 'Reviewed worker report.', 2),
      agyUserLine(2, `${fencedLiveWork}do not Ship the patch`, 20),
      agyReplyLine(3, 'Holding patch.', 21)
    ],
    20
  )
  await harness.refreshAtRest(reopened)
  expect(summarizeConversation(await harness.readItems(reopened.journal))).toEqual([
    `user:${mailPrompt}`,
    'turn:success',
    'tool:read_file',
    'assistant:Reviewed worker report.',
    'status:continued-outside',
    `user:${fencedLiveWork}do not Ship the patch`,
    'assistant:Holding patch.'
  ])
})
