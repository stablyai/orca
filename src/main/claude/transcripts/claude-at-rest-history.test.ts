import { mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import { claudeConversationForkBoundary } from './claude-conversation-fork-boundary'
import {
  claudeTranscriptItemKeys,
  createClaudeTranscriptItemReader
} from './claude-transcript-item-reader'
import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'
import {
  createClaudeAtRestHistoryReconciler,
  isCompleteClaudeAtRestTail
} from './claude-at-rest-history'
import {
  cleanupClaudeAtRestHarnesses,
  setupClaudeAtRestHarness as setup,
  BASE_CLAUDE_ROWS,
  claudePrompt,
  claudeReply,
  claudeRow,
  claudeTurn,
  countStatuses,
  readTexts,
  TEST_NOW,
  TEST_PROVIDER,
  writeClaudeRows
} from './claude-at-rest-history.test-fixture'

function input({ view, journal, logger }: Awaited<ReturnType<typeof setup>>) {
  return { record: view, journal, logger }
}
const extraRoots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await cleanupClaudeAtRestHarnesses()
  for (const dir of extraRoots.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

it('imports a final reply followed by hook metadata exactly once and declines unanswered queued prompts', async () => {
  const rows = [
    claudePrompt('u1', 'd0', 10, 'Continue from terminal'),
    claudeReply('a1', 'u1', 11, 'Completed in terminal'),
    claudeRow('p', 'a1', 12, { type: 'attachment', attachment: { type: 'prompt_snapshot' } }),
    claudeRow('h', 'p', 13, { type: 'attachment', attachment: { type: 'hook_success' } }),
    claudeRow('s', 'h', 14, { type: 'system', subtype: 'stop_hook_summary' })
  ]
  expect(isCompleteClaudeAtRestTail({ rows, rewound: false })).toBe(true)
  const queued = claudeRow('q', 's', 15, {
    type: 'attachment',
    attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'Next' }
  })
  expect(isCompleteClaudeAtRestTail({ rows: [...rows, queued], rewound: false })).toBe(false)
  expect(
    isCompleteClaudeAtRestTail({ rows: rows.filter((row) => row.uuid !== 'a1'), rewound: false })
  ).toBe(false)
  const { configDir, launchDirectory, view, journal, logger } = await setup({
    rows: [...BASE_CLAUDE_ROWS, ...rows]
  })
  await createClaudeAtRestHistoryReconciler().reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toEqual([
    'Initial prompt',
    'Initial reply',
    'Continue from terminal',
    'Completed in terminal'
  ])
  expect(await countStatuses(journal)).toBe(1)

  const cursorBeforeResume = journal.cursor()
  const caughtUp = await catchUpClaudeTranscript({
    sessionId: view.sessionId,
    providerSessionId: TEST_PROVIDER,
    leafUuid: 'a0',
    claudeConfigDir: configDir,
    cwd: launchDirectory,
    sink: createAtRestHistorySink({ journal, record: view }),
    skipEmptyCommit: true,
    logger
  })
  expect(caughtUp).toBe(true)
  expect(journal.cursor()).toEqual(cursorBeforeResume)
  expect(await countStatuses(journal)).toBe(1)
})

it('preserves project and profile isolation', async () => {
  const reconciler = createClaudeAtRestHistoryReconciler()
  const profile = await mkdtemp(join(tmpdir(), 'orca-claude-profile-b-'))
  extraRoots.push(profile)
  for (const options of [
    { launchDirectory: '/tmp/repo-alpha', transcriptCwd: '/tmp/repo-beta' },
    { transcriptHome: join(profile, 'claude-profile-b') }
  ]) {
    const chat = await setup({
      ...options,
      rows: [...BASE_CLAUDE_ROWS, ...claudeTurn('1', 'd0', 10, 'Other chat', 'Leak!')]
    })
    await reconciler.reconcile(input(chat))
    expect(await readTexts(chat.journal)).toEqual(['Initial prompt', 'Initial reply'])
  }
})

it('declines a transcript suffix containing a reply from another session', async () => {
  const chat = await setup({
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u1', 'd0', 10, 'Outside'),
      { ...claudeReply('a1', 'u1', 11, 'Foreign reply'), sessionId: 'foreign-session-id' }
    ]
  })
  await createClaudeAtRestHistoryReconciler().reconcile(input(chat))
  expect(await readTexts(chat.journal)).toEqual(['Initial prompt', 'Initial reply'])
})

it('keeps a saved reply when a later Claude turn reuses its message ID', async () => {
  const repeatedReply = (uuid: string, parent: string, time: number, text: string) => {
    const reply = claudeReply(uuid, parent, time, text)
    return {
      ...reply,
      apiBlockIndex: 0,
      message: {
        id: 'msg-a0',
        role: 'assistant',
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn'
      }
    }
  }
  const chat = await setup({
    initialReplyUuid: 'block:msg-a0:0',
    rows: [
      claudePrompt('u0', null, 0, 'Initial prompt'),
      repeatedReply('a0', 'u0', 1, 'Initial reply'),
      claudePrompt('u1', 'a0', 10, 'Outside'),
      repeatedReply('a1', 'u1', 11, 'Terminal reply')
    ]
  })
  await createClaudeAtRestHistoryReconciler().reconcile(input(chat))
  expect(await readTexts(chat.journal)).toEqual([
    'Initial prompt',
    'Initial reply',
    'Outside',
    'Terminal reply'
  ])
})

it('declines incomplete turns, partial JSONL, and auto compact_boundary; syncs once complete or after /exit', async () => {
  const { transcriptPath, view, journal, logger } = await setup({
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u1', 'd0', 10, 'Running'),
      claudeReply('a1', 'u1', 11, 'Halfway', null)
    ]
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toEqual(['Initial prompt', 'Initial reply'])

  await writeFile(
    transcriptPath,
    `${BASE_CLAUDE_ROWS.map((e) => JSON.stringify(e)).join('\n')}\n{"uuid":"a1"`
  )
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toEqual(['Initial prompt', 'Initial reply'])

  await writeClaudeRows(transcriptPath, [
    ...BASE_CLAUDE_ROWS,
    claudePrompt('u1', 'd0', 10, 'Auto compact mid-turn'),
    claudeRow('c1', 'u1', 11, {
      type: 'system',
      subtype: 'compact_boundary',
      compactMetadata: { trigger: 'auto' },
      content: 'Compacted'
    })
  ])
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toEqual(['Initial prompt', 'Initial reply'])

  await writeClaudeRows(transcriptPath, [
    ...BASE_CLAUDE_ROWS,
    ...claudeTurn('1', 'd0', 10, 'Work in terminal', 'Done before exit'),
    claudePrompt('u-exit', 'd1', 13, '<command-name>/exit</command-name>'),
    claudePrompt('u-exit-out', 'u-exit', 14, '<local-command-stdout>Bye!</local-command-stdout>')
  ])
  await reconciler.reconcile({ record: view, journal, logger })
  expect(reconciler.cacheSize).toBe(1)
  expect(await readTexts(journal)).toContain('Done before exit')
})

it('declines truncated, inode-replaced, and missing-anchor files without marking clean', async () => {
  const { root, transcriptPath, view, journal, logger } = await setup()
  const reconciler = createClaudeAtRestHistoryReconciler()
  await reconciler.reconcile({ record: view, journal, logger })

  await writeClaudeRows(transcriptPath, [claudePrompt('u0', null, 0, 'Short')])
  const bump = new Date(TEST_NOW + 50_000)
  await utimes(transcriptPath, bump, bump)
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toEqual(['Initial prompt', 'Initial reply'])

  const replacementPath = join(root, 'replacement.jsonl')
  await writeClaudeRows(replacementPath, [
    ...BASE_CLAUDE_ROWS,
    ...claudeTurn('1', 'd0', 10, 'Replaced', 'Replaced reply')
  ])
  await rename(replacementPath, transcriptPath)
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toEqual(['Initial prompt', 'Initial reply'])

  reconciler.forget(view.sessionId)
  await writeClaudeRows(
    transcriptPath,
    claudeTurn('-new', null, 10, 'No anchor', 'No anchor reply')
  )
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toEqual(['Initial prompt', 'Initial reply'])
})

it('never repairs a running turn and retries transient write failures without caching decline', async () => {
  const runningChat = await setup({
    sessionId: 'running-turn-chat',
    withRunningTurn: true,
    rows: [...BASE_CLAUDE_ROWS, ...claudeTurn('1', 'd0', 10, 'Running', 'Finished reply')]
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  await reconciler.reconcile(input(runningChat))
  expect(
    readAgentJournalTurn((await runningChat.journal.reads.runningTurn())?.item.body)?.state
  ).toBe('running')
  await runningChat.journal.appendItem(
    { provider: 'orca', clientMessageId: 'turn-running' },
    { kind: 'turn', turnId: 't-running', state: 'completed', completedAt: TEST_NOW + 6000 },
    { fence: 1, turnScope: { kind: 'thread' } }
  )
  await reconciler.reconcile(input(runningChat))
  expect(await readTexts(runningChat.journal)).toContain('Finished reply')

  const { view, journal, logger } = await setup({
    sessionId: 'transient-retry-chat',
    rows: [...BASE_CLAUDE_ROWS, ...claudeTurn('1', 'd0', 10, 'Retry', 'Recovered reply')]
  })
  const appendSpy = vi
    .spyOn(journal, 'appendSteps')
    .mockRejectedValueOnce(new Error('transient-sqlite-busy'))
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toEqual(['Initial prompt', 'Initial reply'])
  appendSpy.mockRestore()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toContain('Recovered reply')
})

it('imports a completed peer turn once without replaying the hidden SendMessage as user text', async () => {
  const delivery = {
    ...claudePrompt('u1', 'd0', 10, '<cross-session-message>done</cross-session-message>'),
    isMeta: true
  }
  const reply = claudeReply('a1', 'u1', 11, 'Peer reply')
  const peer = { ...delivery, origin: { kind: 'peer' } }
  const chat = await setup({ rows: [...BASE_CLAUDE_ROWS, delivery, reply] })
  const history = createClaudeAtRestHistoryReconciler()
  const advance = {
    ...input(chat),
    settlement: {
      epoch: chat.journal.cursor().epoch,
      turns: [],
      committedAt: TEST_NOW,
      fence: 1,
      generation: null
    }
  }
  expect(await history.proveAdvance(advance)).toBeUndefined()
  const rows = [...BASE_CLAUDE_ROWS, peer, reply]
  await writeClaudeRows(chat.transcriptPath, rows)
  const apply = await history.proveAdvance(advance)
  expect(await apply?.()).toBe(true)
  await history.reconcile(input(chat))
  expect(await readTexts(chat.journal)).toEqual(['Initial prompt', 'Initial reply', 'Peer reply'])

  // A legacy transcript can omit the streamed index and the blank block at position zero.
  await chat.journal.appendItem(
    { provider: 'claude', sessionId: TEST_PROVIDER, uuid: 'block:msg-a2:1' },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Saved reply' }] },
    { fence: 1, turnScope: { kind: 'thread' } }
  )
  await writeClaudeRows(chat.transcriptPath, [
    ...rows,
    { ...peer, uuid: 'u2', parentUuid: 'a1' },
    claudeReply('a2', 'u2', 13, 'Saved reply'),
    claudeReply('fix', 'a2', 14, 'Updated reply')
  ])
  expect(await history.proveAdvance(advance)).toBeUndefined()
})

it('gives peer and turnOrigin-only deliveries separate turns, skips silent deliveries, and keeps mixed tool results and fork boundaries intact', async () => {
  const peerDelivery = {
    ...claudePrompt('u-peer', 'a1', 12, '<cross-session-message>ping</cross-session-message>'),
    isMeta: true,
    origin: { kind: 'peer' },
    turnOrigin: 'peer'
  }
  const silentSystem = {
    ...claudePrompt('u-silent', 'a2', 14, '[Cross-session delivery notice] delivered'),
    isMeta: true,
    turnOrigin: 'system'
  }
  const syntheticNoReply = claudeRow('a-silent', 'u-silent', 15, {
    type: 'assistant',
    isApiErrorMessage: false,
    message: {
      id: 'msg-a-silent',
      role: 'assistant',
      model: '<synthetic>',
      stop_reason: 'stop_sequence',
      stop_sequence: '',
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      },
      content: [{ type: 'text', text: 'No response requested.' }]
    }
  })
  const systemWake = {
    ...claudePrompt('u-sys', 'a-silent', 16, 'Scheduled wake'),
    isMeta: true,
    turnOrigin: 'system'
  }
  const toolCall = claudeRow('a3', 'u-sys', 17, {
    type: 'assistant',
    message: {
      id: 'msg-a3',
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'a.ts' } }],
      stop_reason: 'tool_use'
    }
  })
  const mixedDelivery = claudeRow('u-mixed', 'a3', 18, {
    type: 'user',
    isMeta: true,
    origin: { kind: 'peer' },
    turnOrigin: 'peer',
    message: {
      role: 'user',
      content: [
        { type: 'text', text: '<cross-session-message>mid-call</cross-session-message>' },
        { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }
      ]
    }
  })
  const rows = [
    ...BASE_CLAUDE_ROWS,
    { ...claudePrompt('u1', 'd0', 10, 'First question'), turnOrigin: 'sdk' },
    claudeReply('a1', 'u1', 11, 'First answer'),
    peerDelivery,
    claudeReply('a2', 'u-peer', 13, 'Peer answer'),
    silentSystem,
    syntheticNoReply,
    systemWake,
    toolCall,
    mixedDelivery,
    claudeReply('a4', 'u-mixed', 19, 'System answer after tool')
  ]
  const chat = await setup({ rows })
  const caughtUp = await catchUpClaudeTranscript({
    sessionId: chat.view.sessionId,
    providerSessionId: TEST_PROVIDER,
    leafUuid: 'a0',
    claudeConfigDir: chat.configDir,
    cwd: chat.launchDirectory,
    sink: createAtRestHistorySink({ journal: chat.journal, record: chat.view }),
    logger: chat.logger
  })
  expect(caughtUp).toBe(true)
  expect(await readTexts(chat.journal)).toEqual([
    'Initial prompt',
    'Initial reply',
    'First question',
    'First answer',
    'Peer answer',
    'System answer after tool'
  ])
  const frame = await chat.journal.history({ direction: 'tail' })
  const items = frame.result.ok ? frame.result.page.items : []
  const turnOf = (text: string) => {
    const item = items.find(
      (entry) =>
        entry.body.kind === 'message' &&
        entry.body.role === 'assistant' &&
        entry.body.blocks.some((block) => block.type === 'text' && block.text === text)
    )
    return item?.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : null
  }
  const toolItem = items.find(
    (entry) => entry.body.kind === 'tool-call' && entry.body.callId === 'toolu_1'
  )
  const firstTurn = turnOf('First answer')
  const peerTurn = turnOf('Peer answer')
  const systemTurn = turnOf('System answer after tool')
  expect(firstTurn).not.toBeNull()
  expect(peerTurn).not.toBeNull()
  expect(systemTurn).not.toBeNull()
  expect(new Set([firstTurn, peerTurn, systemTurn]).size).toBe(3)
  expect(toolItem?.turnScope).toEqual({ kind: 'turn', turnItemId: systemTurn })
  expect(items.filter((entry) => entry.body.kind === 'turn')).toHaveLength(3)

  // Structural callers keep task-only root/fork semantics and hidden peer key omission.
  expect(isClaudeTranscriptRootPrompt(peerDelivery)).toBe(false)
  expect(claudeTranscriptItemKeys(peerDelivery, TEST_PROVIDER)).toEqual([])
  const mixedTaskRow = claudeRow('u-task-mixed', 'a3', 18, {
    type: 'user',
    origin: { kind: 'task-notification' },
    message: {
      role: 'user',
      content: [
        { type: 'text', text: '<task-notification>done</task-notification>' },
        { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }
      ]
    }
  })
  const forkEntries = [
    { ...claudePrompt('u1', null, 10, 'Ask') },
    { ...toolCall, parentUuid: 'u1' },
    mixedTaskRow,
    claudeReply('a-after', 'u-task-mixed', 19, 'After task')
  ] as unknown as Parameters<typeof claudeConversationForkBoundary>[0]
  expect(
    claudeConversationForkBoundary(forkEntries, {
      selectedItemId: 'item-1',
      beforeMessage: { sessionId: TEST_PROVIDER, uuid: 'u-task-mixed' },
      settled: true
    })
  ).toBe('u-task-mixed')
})

it('reopens a separate turn for a peer delivery after a quota failure', async () => {
  const quotaError = claudeRow('a-quota', 'u1', 11, {
    type: 'assistant',
    isApiErrorMessage: true,
    error: 'rate_limit',
    message: {
      id: 'msg-a-quota',
      role: 'assistant',
      model: '<synthetic>',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: "You've hit your limit · resets 3pm (UTC)" }]
    }
  })
  const peerDelivery = {
    ...claudePrompt('u-peer', 'a-quota', 12, '<cross-session-message>wake</cross-session-message>'),
    isMeta: true,
    origin: { kind: 'peer' },
    turnOrigin: 'peer'
  }
  const chat = await setup({
    rows: [
      ...BASE_CLAUDE_ROWS,
      { ...claudePrompt('u1', 'd0', 10, 'Ask before limit'), turnOrigin: 'sdk' },
      quotaError,
      peerDelivery,
      claudeReply('a-peer', 'u-peer', 13, 'Recovered peer answer')
    ]
  })
  const caughtUp = await catchUpClaudeTranscript({
    sessionId: chat.view.sessionId,
    providerSessionId: TEST_PROVIDER,
    leafUuid: 'a0',
    claudeConfigDir: chat.configDir,
    cwd: chat.launchDirectory,
    sink: createAtRestHistorySink({ journal: chat.journal, record: chat.view }),
    logger: chat.logger
  })
  expect(caughtUp).toBe(true)
  const frame = await chat.journal.history({ direction: 'tail' })
  const items = frame.result.ok ? frame.result.page.items : []
  const turns = items.filter((entry) => entry.body.kind === 'turn')
  const peerReply = items.find(
    (entry) =>
      entry.body.kind === 'message' &&
      entry.body.role === 'assistant' &&
      entry.body.blocks.some(
        (block) => block.type === 'text' && block.text === 'Recovered peer answer'
      )
  )
  expect(turns).toHaveLength(2)
  expect(peerReply?.turnScope).toEqual({ kind: 'turn', turnItemId: turns[1]!.itemId })
})

it('adopts a saved Orca user send even when meta/delivery flags appear, while ignoring non-user item collisions', async () => {
  const savedMetaRow = {
    ...claudePrompt('u-saved-meta', 'd0', 10, 'Saved meta prompt'),
    isMeta: true,
    origin: { kind: 'peer' },
    turnOrigin: 'peer'
  }
  const collidingPeerRow = {
    ...claudePrompt(
      'u-tool-collision',
      'a-saved',
      12,
      '<cross-session-message>hi</cross-session-message>'
    ),
    isMeta: true,
    origin: { kind: 'peer' },
    turnOrigin: 'peer'
  }
  const chat = await setup({
    rows: [
      ...BASE_CLAUDE_ROWS,
      savedMetaRow,
      claudeReply('a-saved', 'u-saved-meta', 11, 'Reply to saved send'),
      collidingPeerRow,
      claudeReply('a-peer', 'u-tool-collision', 13, 'Reply to colliding peer')
    ]
  })
  const savedUser = await chat.journal.appendItem(
    { provider: 'claude', sessionId: TEST_PROVIDER, uuid: 'u-saved-meta' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Saved meta prompt' }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const savedTurn = await chat.journal.appendItem(
    { provider: 'orca', clientMessageId: 'turn-saved-meta' },
    {
      kind: 'turn',
      turnId: 't-saved-meta',
      state: 'completed',
      startedAt: TEST_NOW + 10_000,
      completedAt: TEST_NOW + 11_000,
      userItemId: savedUser.itemId
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await chat.journal.appendItem(
    { provider: 'claude', sessionId: TEST_PROVIDER, uuid: 'u-tool-collision' },
    { kind: 'tool-call', name: 'Read', input: {}, callId: 'call-collision', state: 'completed' },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: savedTurn.itemId } }
  )

  const caughtUp = await catchUpClaudeTranscript({
    sessionId: chat.view.sessionId,
    providerSessionId: TEST_PROVIDER,
    leafUuid: 'a0',
    claudeConfigDir: chat.configDir,
    cwd: chat.launchDirectory,
    sink: createAtRestHistorySink({ journal: chat.journal, record: chat.view }),
    logger: chat.logger
  })
  expect(caughtUp).toBe(true)
  const frame = await chat.journal.history({ direction: 'tail' })
  const items = frame.result.ok ? frame.result.page.items : []
  const userRowsForSaved = items.filter(
    (entry) =>
      entry.body.kind === 'message' &&
      entry.body.role === 'user' &&
      entry.body.blocks.some((block) => block.type === 'text' && block.text === 'Saved meta prompt')
  )
  const replyToSaved = items.find(
    (entry) =>
      entry.body.kind === 'message' &&
      entry.body.role === 'assistant' &&
      entry.body.blocks.some(
        (block) => block.type === 'text' && block.text === 'Reply to saved send'
      )
  )
  const replyToPeer = items.find(
    (entry) =>
      entry.body.kind === 'message' &&
      entry.body.role === 'assistant' &&
      entry.body.blocks.some(
        (block) => block.type === 'text' && block.text === 'Reply to colliding peer'
      )
  )
  expect(userRowsForSaved).toHaveLength(1)
  expect(replyToSaved?.turnScope).toEqual({ kind: 'turn', turnItemId: savedTurn.itemId })
  expect(replyToPeer?.turnScope?.kind).toBe('turn')
  expect(
    replyToPeer?.turnScope?.kind === 'turn' ? replyToPeer.turnScope.turnItemId : null
  ).not.toBe(savedTurn.itemId)

  // Incremental preload resolves hidden opener keys through the same import key set.
  const incremental = await createClaudeTranscriptItemReader(
    chat.journal.reads,
    chat.view.sessionId,
    [],
    []
  )
  await incremental.loadRows([savedMetaRow], TEST_PROVIDER)
  expect(incremental.saved(savedUser.itemId)?.itemId).toBe(savedUser.itemId)
})
