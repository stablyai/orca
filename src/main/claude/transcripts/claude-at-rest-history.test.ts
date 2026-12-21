import { mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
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
    sink: createAtRestHistorySink(journal, view.currentFence),
    skipEmptyCommit: true,
    logger
  })
  expect(caughtUp).toBe(true)
  expect(journal.cursor()).toEqual(cursorBeforeResume)
  expect(await countStatuses(journal)).toBe(1)
})

it('imports the unpinned Git worktree bucket only when its path is known', async () => {
  const { view, journal, logger } = await setup({
    unpinned: true,
    rows: [...BASE_CLAUDE_ROWS, ...claudeTurn('1', 'd0', 10, 'Outside', 'Worktree reply')]
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  const location = { ...view.location, workspaceId: 'unknown' }
  await reconciler.reconcile({ record: { ...view, location }, journal, logger })
  expect(reconciler.cacheSize).toBe(0)
  await reconciler.reconcile({ record: { ...view, launchDirectory: '/pinned' }, journal, logger })
  expect(await readTexts(journal)).toEqual(['Initial prompt', 'Initial reply'])
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toContain('Worktree reply')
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

it('preserves compaction ancestry and excludes foreign branches and sidechains', async () => {
  const { view, journal, logger } = await setup({
    rows: [
      ...BASE_CLAUDE_ROWS,
      ...claudeTurn('-foreign', 'u0', 5, 'Foreign branch prompt', 'Foreign branch reply'),
      { ...claudeReply('s1', 'd0', 7, 'Sidechain'), isSidechain: true },
      claudeRow('c1', null, 8, {
        logicalParentUuid: 'd0',
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Compacted'
      }),
      ...claudeTurn('2', 'c1', 10, 'After compaction', 'Compacted reply')
    ]
  })
  await createClaudeAtRestHistoryReconciler().reconcile({ record: view, journal, logger })
  const texts = await readTexts(journal)
  expect(texts).toContain('Compacted reply')
  expect(texts).not.toContain('Foreign branch prompt')
  expect(texts).not.toContain('Sidechain')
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

it('advances over committed external turns when the original Claude leaf is out of range', async () => {
  const chat = await setup()
  const reader = createClaudeAtRestHistoryReconciler({ maxRecords: 4 })
  const rows = [...BASE_CLAUDE_ROWS]
  for (const id of [1, 2, 3]) {
    rows.push(...claudeTurn(String(id), `d${id - 1}`, id * 10, `Question ${id}`, `Answer ${id}`))
    await writeClaudeRows(chat.transcriptPath, rows)
    await reader.reconcile(input(chat))
  }
  expect(await readTexts(chat.journal)).toEqual([
    'Initial prompt',
    'Initial reply',
    'Question 1',
    'Answer 1',
    'Question 2',
    'Answer 2',
    'Question 3',
    'Answer 3'
  ])
  expect(await countStatuses(chat.journal)).toBe(1)
})

it('emits one divider across consecutive external turns or rewind+forward, and a fresh one after an Orca turn', async () => {
  const rows1 = [...BASE_CLAUDE_ROWS, ...claudeTurn('1', 'd0', 10, 'Ext 1', 'Ext reply 1')]
  const { transcriptPath, record, view, journal, logger } = await setup({
    rows: rows1
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  await reconciler.reconcile({ record: view, journal, logger })
  const rows2 = [...rows1, ...claudeTurn('2', 'd1', 13, 'Ext 2', 'Ext reply 2')]
  await writeClaudeRows(transcriptPath, rows2)
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await countStatuses(journal)).toBe(1)

  const orcaView = agentSessionConversationView({
    ...record,
    providerHandleChain: [
      {
        linkId: 'link-2',
        handle: claudeProviderHandle(TEST_PROVIDER, 'a2'),
        origin: 'resumed',
        mintedAtFence: 1,
        observedAt: TEST_NOW + 16_000
      }
    ]
  })
  await writeClaudeRows(transcriptPath, [
    ...rows2,
    ...claudeTurn('3', 'd2', 20, 'Ext 3', 'Ext reply 3')
  ])
  await reconciler.reconcile({ record: orcaView, journal, logger })
  expect(await countStatuses(journal)).toBe(2)

  const rw1 = [...BASE_CLAUDE_ROWS, ...claudeTurn('-rw1', 'u0', 10, 'Rewound 1', 'Rewound reply 1')]
  const rewound = await setup({ sessionId: 'rewind-divider', rows: rw1 })
  await reconciler.reconcile(input(rewound))
  await writeClaudeRows(rewound.transcriptPath, [
    ...rw1,
    ...claudeTurn('-rw2', 'd-rw1', 13, 'Forward', 'Forward reply')
  ])
  await reconciler.reconcile(input(rewound))
  expect(await countStatuses(rewound.journal)).toBe(1)
})

it('skips at-rest reconciliation when an unmaterialized rewind fork replaces the active session', async () => {
  const chat = await setup({
    sessionId: 'pending-rewind-fork',
    rewind: {
      operationId: 'rw-1',
      callerKey: 'caller-1',
      itemId: 'item-1',
      expectedEpoch: 'epoch-1',
      phase: 'completed',
      providerFork: {
        sessionId: 'forked-session-id',
        sourceSessionId: TEST_PROVIDER,
        replacesSessionId: TEST_PROVIDER
      }
    },
    rows: [...BASE_CLAUDE_ROWS, ...claudeTurn('1', 'd0', 10, 'Abandoned', 'Abandoned reply')]
  })
  await createClaudeAtRestHistoryReconciler().reconcile(input(chat))
  expect(await readTexts(chat.journal)).toEqual(['Initial prompt', 'Initial reply'])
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
