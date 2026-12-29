import { mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import { claudeConversationForkBoundary } from './claude-conversation-fork-boundary'
import { scanClaudeUsageLimitProof } from './claude-usage-limit-proof'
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

it('proves external advance for a completed peer SendMessage turn without leaking raw XML (#78746)', async () => {
  const peerRow = (overrides: Record<string, unknown> = {}) =>
    claudeRow('u-peer', 'd0', 10, {
      type: 'user',
      isMeta: true,
      origin: { kind: 'peer' },
      message: {
        role: 'user',
        content: '<cross-session-message>from peer</cross-session-message>'
      },
      ...overrides
    })
  const peerEnd = [
    claudeReply('a-peer', 'u-peer', 11, 'Peer reply'),
    claudeRow('d-peer', 'a-peer', 12, {
      type: 'system',
      subtype: 'turn_duration',
      durationMs: 1200
    })
  ]
  const settlement = {
    epoch: 'epoch-1',
    turns: [],
    committedAt: TEST_NOW,
    fence: 1,
    generation: null
  }
  const reconciler = createClaudeAtRestHistoryReconciler()

  const valid = await setup({
    sessionId: 'peer-valid-chat',
    rows: [...BASE_CLAUDE_ROWS, peerRow(), ...peerEnd]
  })
  const apply = await reconciler.proveAdvance({
    ...input(valid),
    settlement,
    signal: new AbortController().signal
  })
  expect(apply).toBeTypeOf('function')
  expect(await apply?.(new AbortController().signal)).toBe(true)
  await reconciler.reconcile(input(valid))
  const texts = await readTexts(valid.journal)
  expect(texts).toContain('Peer reply')
  expect(texts.some((text) => text.includes('cross-session-message'))).toBe(false)
  expect(await countStatuses(valid.journal)).toBe(1)
  expect(
    await reconciler.proveAdvance({
      ...input(valid),
      settlement,
      signal: new AbortController().signal
    })
  ).toBeUndefined()

  for (const [label, rows] of [
    ['missing-origin', [peerRow({ origin: undefined }), ...peerEnd]],
    ['other-origin', [peerRow({ origin: { kind: 'other' } }), ...peerEnd]],
    ['string-origin', [peerRow({ origin: 'peer' }), ...peerEnd]],
    ['synthetic-peer', [peerRow({ isSynthetic: true }), ...peerEnd]],
    ['compact-summary-peer', [peerRow({ isCompactSummary: true }), ...peerEnd]],
    [
      'tool-result-only-peer',
      [
        peerRow({
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'ok' }]
          }
        }),
        ...peerEnd
      ]
    ],
    ['unanswered-peer', [peerRow()]],
    ['partial-peer-reply', [peerRow(), claudeReply('a-peer', 'u-peer', 11, 'Partial', null)]],
    [
      'error-peer-reply',
      [
        peerRow(),
        claudeRow('a-peer', 'u-peer', 11, {
          type: 'assistant',
          isApiErrorMessage: true,
          message: {
            id: 'msg-err',
            role: 'assistant',
            content: [{ type: 'text', text: 'Failed' }],
            stop_reason: 'end_turn'
          }
        })
      ]
    ],
    [
      'task-notification',
      [
        claudeRow('u-peer', 'd0', 10, {
          type: 'user',
          origin: { kind: 'task-notification' },
          message: { role: 'user', content: '<task-notification>done</task-notification>' }
        }),
        ...peerEnd
      ]
    ]
  ] as const) {
    const rejected = await setup({
      sessionId: `peer-reject-${label}`,
      rows: [...BASE_CLAUDE_ROWS, ...rows]
    })
    const result = await reconciler.proveAdvance({
      ...input(rejected),
      settlement,
      signal: new AbortController().signal
    })
    expect(result, label).toBeUndefined()
  }
})

it('proves external advance when a peer SendMessage arrives after an unanswered prompt (#78746)', async () => {
  const peerRow = claudeRow('u-peer', 'u-mid', 10, {
    type: 'user',
    isMeta: true,
    origin: { kind: 'peer' },
    message: {
      role: 'user',
      content: '<cross-session-message>from peer</cross-session-message>'
    }
  })
  const peerEnd = [
    claudeReply('a-peer', 'u-peer', 11, 'Peer reply'),
    claudeRow('d-peer', 'a-peer', 12, {
      type: 'system',
      subtype: 'turn_duration',
      durationMs: 1200
    })
  ]
  const settlement = {
    epoch: 'epoch-1',
    turns: [],
    committedAt: TEST_NOW,
    fence: 1,
    generation: null
  }
  const reconciler = createClaudeAtRestHistoryReconciler()

  const interleaved = await setup({
    sessionId: 'peer-interleaved-chat',
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u-mid', 'd0', 9, 'User prompt before peer'),
      peerRow,
      ...peerEnd
    ]
  })
  const apply = await reconciler.proveAdvance({
    ...input(interleaved),
    settlement,
    signal: new AbortController().signal
  })
  expect(apply).toBeTypeOf('function')
  expect(await apply?.(new AbortController().signal)).toBe(true)
  await reconciler.reconcile(input(interleaved))
  const interleavedTexts = await readTexts(interleaved.journal)
  expect(interleavedTexts.filter((text) => text === 'Peer reply')).toHaveLength(1)
  expect(interleavedTexts.some((text) => text.includes('cross-session-message'))).toBe(false)
  expect(await countStatuses(interleaved.journal)).toBe(1)

  const unanswered = await setup({
    sessionId: 'peer-interleaved-unanswered',
    rows: [...BASE_CLAUDE_ROWS, claudePrompt('u-mid', 'd0', 9, 'User prompt before peer'), peerRow]
  })
  expect(
    await reconciler.proveAdvance({
      ...input(unanswered),
      settlement,
      signal: new AbortController().signal
    })
  ).toBeUndefined()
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

async function importRows(rows: Record<string, unknown>[]) {
  const chat = await setup({ rows: [...BASE_CLAUDE_ROWS, ...rows] })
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
  return {
    texts: await readTexts(chat.journal),
    turns: items.filter((item) => item.body.kind === 'turn').map((item) => item.itemId),
    turnOf: (needle: string) => {
      const scope = items.find((item) => JSON.stringify(item.body).includes(needle))?.turnScope
      return scope?.kind === 'turn' ? scope.turnItemId : null
    }
  }
}
const delivered = (row: Record<string, unknown>, turnOrigin: string) => ({
  ...row,
  isMeta: true,
  turnOrigin,
  ...(turnOrigin === 'peer' ? { origin: { kind: 'peer' } } : {})
})

it.each(['peer', 'system'])(
  'imports the answer to a hidden %s delivery as its own turn',
  async (turnOrigin) => {
    const { texts, turns, turnOf } = await importRows([
      claudePrompt('u1', 'd0', 10, 'Question'),
      claudeReply('a1', 'u1', 11, 'First answer'),
      delivered(claudePrompt('x', 'a1', 12, 'hidden'), turnOrigin),
      claudeReply('a2', 'x', 13, 'Second answer')
    ])
    expect(texts).toEqual([
      'Initial prompt',
      'Initial reply',
      'Question',
      'First answer',
      'Second answer'
    ])
    expect(turns).toHaveLength(2)
    expect([turnOf('First answer'), turnOf('Second answer')]).toEqual(turns)
  }
)

it('imports an injected image source with its prompt and leaves literal text as a new turn', async () => {
  const source = '[Image: source: /a.png]'
  const rows = [
    claudePrompt('u1', 'd0', 10, 'Describe this'),
    { ...claudePrompt('src', 'u1', 11, source), isMeta: true },
    claudeReply('a1', 'src', 12, 'A circle'),
    claudePrompt('u2', 'a1', 13, source),
    claudeReply('a2', 'u2', 14, 'Second answer')
  ]
  const { turns, turnOf } = await importRows(rows)
  expect([turnOf('A circle'), turnOf('Second answer')]).toEqual(turns)
  expect(turnOf(source)).toBe(turns[0])
  expect(scanClaudeUsageLimitProof(rows, TEST_PROVIDER, (id) => id === 'u1')?.at).toBe(
    TEST_NOW + 12_000
  )
})

const imageOnlyRows = [
  claudePrompt('u1', 'd0', 10, 'Question'),
  claudeReply('a1', 'u1', 11, 'First answer'),
  claudeRow('u2', 'a1', 12, {
    type: 'user',
    message: {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }
      ]
    }
  }),
  { ...claudePrompt('src', 'u2', 13, '[Image: source: /b.png]'), isMeta: true },
  claudeReply('a2', 'src', 14, 'Second answer')
]

it('opens a turn for a prompt that holds only an image', async () => {
  const { turns, turnOf } = await importRows(imageOnlyRows)
  expect(turns).toHaveLength(2)
  expect([turnOf('First answer'), turnOf('Second answer')]).toEqual(turns)
  expect(turnOf('/b.png')).toBe(turns[1])
  expect(scanClaudeUsageLimitProof(imageOnlyRows, TEST_PROVIDER, (id) => id === 'u1')?.at).toBe(
    TEST_NOW + 11_000
  )

  const chat = await setup({ rows: [...BASE_CLAUDE_ROWS, ...imageOnlyRows] })
  const apply = await createClaudeAtRestHistoryReconciler().proveAdvance({
    ...input(chat),
    settlement: {
      epoch: chat.journal.cursor().epoch,
      turns: [],
      committedAt: TEST_NOW,
      fence: 1,
      generation: null
    }
  })
  expect(await apply?.()).toBe(true)
})

it('imports a delivery Claude did not answer without a turn', async () => {
  const { turns, turnOf } = await importRows([
    claudePrompt('u1', 'd0', 10, 'Question'),
    claudeReply('a1', 'u1', 11, 'First answer'),
    delivered(claudePrompt('silent', 'a1', 12, 'hidden'), 'system'),
    delivered(claudePrompt('x', 'silent', 13, 'hidden'), 'peer'),
    claudeReply('a2', 'x', 14, 'Second answer')
  ])
  expect(turns).toHaveLength(2)
  expect([turnOf('First answer'), turnOf('Second answer')]).toEqual(turns)
})

it('keeps a tool result and its answer on the calling turn when a delivery carries it', async () => {
  const { turns, turnOf } = await importRows([
    claudePrompt('u1', 'd0', 10, 'Question'),
    claudeRow('a1', 'u1', 11, {
      type: 'assistant',
      message: {
        id: 'msg-a1',
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'a.ts' } }],
        stop_reason: 'tool_use'
      }
    }),
    delivered(
      claudeRow('x', 'a1', 12, {
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'hidden' },
            { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }
          ]
        }
      }),
      'peer'
    ),
    claudeReply('a2', 'x', 13, 'Answer after tool')
  ])
  expect(turns).toHaveLength(1)
  expect([turnOf('toolu_1'), turnOf('Answer after tool')]).toEqual([turns[0], turns[0]])
})

it('keeps a tool result and its answer on the calling turn across a separate peer delivery', async () => {
  const { texts, turns, turnOf } = await importRows([
    claudePrompt('u1', 'd0', 10, 'Question'),
    claudeRow('a1', 'u1', 11, {
      type: 'assistant',
      message: {
        id: 'msg-a1',
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'a.ts' } }],
        stop_reason: 'tool_use'
      }
    }),
    delivered(claudePrompt('x', 'a1', 12, 'hidden'), 'peer'),
    claudeRow('r1', 'x', 13, {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }]
      }
    }),
    claudeReply('a2', 'r1', 14, 'Answer after tool')
  ])
  expect(texts).not.toContain('hidden')
  expect(turns).toHaveLength(1)
  expect([turnOf('toolu_1'), turnOf('Answer after tool')]).toEqual([turns[0], turns[0]])
})

it('imports the answer to a delivery that follows a usage limit as its own turn', async () => {
  const { turns, turnOf } = await importRows([
    claudePrompt('u1', 'd0', 10, 'Question'),
    claudeRow('a1', 'u1', 11, {
      type: 'assistant',
      isApiErrorMessage: true,
      error: 'rate_limit',
      message: {
        id: 'msg-a1',
        role: 'assistant',
        model: '<synthetic>',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: "You've hit your limit · resets 3pm (UTC)" }]
      }
    }),
    delivered(claudePrompt('x', 'a1', 12, 'hidden'), 'peer'),
    claudeReply('a2', 'x', 13, 'Recovered answer')
  ])
  expect(turns).toHaveLength(2)
  expect(turnOf('Recovered answer')).toBe(turns[1])
})

it('refuses an advance whose delivery turn takes it past the history item limit', async () => {
  // Keys: every call, two replies and the turn each opens. The limit is 4,096.
  const advanceWith = async (calls: number, later: Record<string, unknown>[] = []) => {
    const rows: Record<string, unknown>[] = [...BASE_CLAUDE_ROWS]
    let parent = 'd0'
    for (let first = 0; first < calls; first += 818) {
      const uuid = `tools${first}`
      rows.push(
        claudeRow(uuid, parent, 3, {
          type: 'assistant',
          message: {
            id: `msg-${uuid}`,
            role: 'assistant',
            stop_reason: 'tool_use',
            content: Array.from({ length: Math.min(818, calls - first) }, (_, index) => ({
              type: 'tool_use',
              id: `toolu_${first + index}`,
              name: 'Read',
              input: { file_path: 'a.ts' }
            }))
          }
        })
      )
      parent = uuid
    }
    rows.push(
      claudeReply('a1', parent, 10, 'Previous answer'),
      delivered(claudePrompt('x', 'a1', 11, 'hidden'), 'peer'),
      claudeReply('a2', 'x', 12, 'New answer'),
      ...later
    )
    const chat = await setup({ sessionId: `limit-${calls}`, rows })
    const { epoch } = chat.journal.cursor()
    const apply = await createClaudeAtRestHistoryReconciler().proveAdvance({
      ...input(chat),
      settlement: { epoch, turns: [], committedAt: TEST_NOW, fence: 1, generation: null }
    })
    if (apply) {
      expect(await apply()).toBe(true)
      await createClaudeAtRestHistoryReconciler().reconcile(input(chat))
    }
    return { approved: Boolean(apply), texts: await readTexts(chat.journal) }
  }
  const fits = await advanceWith(4_087)
  expect(fits.approved).toBe(true)
  expect(fits.texts).toContain('New answer')
  expect((await advanceWith(4_088)).approved).toBe(false)
  // A person's prompt, its answer and their turn take three more.
  const later = [
    claudePrompt('u3', 'a2', 13, 'Follow-up'),
    claudeReply('a3', 'u3', 14, 'Follow-up answer')
  ]
  expect((await advanceWith(4_084, later)).texts).toContain('Follow-up answer')
  expect((await advanceWith(4_085, later)).approved).toBe(false)
})

it('includes the reply after an image source in a fork and stops at the next real prompt', () => {
  const sessionId = TEST_PROVIDER
  const source = { role: 'user', content: '[Image: source: /a.png]' }
  const entries = [
    { type: 'user', sessionId, uuid: 'u1', message: { role: 'user', content: 'Describe this' } },
    { type: 'user', sessionId, uuid: 'src', parentUuid: 'u1', isMeta: true, message: source },
    {
      type: 'assistant',
      sessionId,
      uuid: 'a1',
      parentUuid: 'src',
      message: { role: 'assistant', content: 'A circle' }
    },
    { type: 'user', sessionId, uuid: 'u2', parentUuid: 'a1', message: source }
  ]
  expect(
    claudeConversationForkBoundary(entries, {
      selectedItemId: 'item',
      rootMessage: { sessionId, uuid: 'u1' },
      throughMessage: { sessionId, uuid: 'a1' },
      settled: true
    })
  ).toBe('a1')
})

it('ends a fork before a later prompt that holds only an image', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: saved rows, which the fork reader takes as SDK entries.
  const entries = imageOnlyRows as unknown as Parameters<typeof claudeConversationForkBoundary>[0]
  const boundary = (root: string, through: string) =>
    claudeConversationForkBoundary(entries, {
      selectedItemId: 'item',
      rootMessage: { sessionId: TEST_PROVIDER, uuid: root },
      throughMessage: { sessionId: TEST_PROVIDER, uuid: through },
      settled: true
    })
  expect([boundary('u1', 'a1'), boundary('u2', 'a2')]).toEqual(['a1', 'a2'])
})

it('leaves the fork point and usage proof where they were when a later row has a delivery origin', () => {
  const rows = [
    claudePrompt('u1', null, 10, 'Ask'),
    claudeReply('a1', 'u1', 11, 'First'),
    { ...claudePrompt('x', 'a1', 12, 'hello'), turnOrigin: 'system' },
    claudeReply('a2', 'x', 13, 'Second')
  ]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: saved rows, which the fork reader takes as SDK entries.
  const entries = rows as unknown as Parameters<typeof claudeConversationForkBoundary>[0]
  expect(
    claudeConversationForkBoundary(entries, {
      selectedItemId: 'item',
      throughMessage: { sessionId: TEST_PROVIDER, uuid: 'a1' },
      settled: true
    })
  ).toBe('a1')
  expect(scanClaudeUsageLimitProof(rows, TEST_PROVIDER, (id) => id === 'u1')?.at).toBe(
    1_800_000_011_000
  )
})
