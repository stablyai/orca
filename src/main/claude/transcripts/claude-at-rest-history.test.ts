import { mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import { createClaudeAtRestHistoryReconciler } from './claude-at-rest-history'
import * as fixture from './claude-at-rest-history.test-fixture'

const {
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
} = fixture
const extraRoots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await fixture.cleanupClaudeAtRestHarnesses()
  for (const dir of extraRoots.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

it('appends completed external turns and avoids double settlement on normal resume', async () => {
  const { configDir, launchDirectory, view, journal, logger } =
    await fixture.setupClaudeAtRestHarness({
      rows: [
        ...BASE_CLAUDE_ROWS,
        ...claudeTurn('1', 'd0', 10, 'Continue from terminal', 'Completed in terminal')
      ]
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

it('preserves project and profile isolation', async () => {
  const reconciler = createClaudeAtRestHistoryReconciler()
  const otherProject = await fixture.setupClaudeAtRestHarness({
    sessionId: 'project-isolated',
    launchDirectory: '/tmp/repo-alpha',
    transcriptCwd: '/tmp/repo-beta',
    rows: [...BASE_CLAUDE_ROWS, ...claudeTurn('1', 'd0', 10, 'Other project', 'Leak!')]
  })
  await reconciler.reconcile({
    record: otherProject.view,
    journal: otherProject.journal,
    logger: otherProject.logger
  })
  expect(await readTexts(otherProject.journal)).toEqual(['Initial prompt', 'Initial reply'])

  const otherProfileRoot = await mkdtemp(join(tmpdir(), 'orca-claude-profile-b-'))
  extraRoots.push(otherProfileRoot)
  const otherProfile = await fixture.setupClaudeAtRestHarness({
    sessionId: 'profile-isolated',
    transcriptHome: join(otherProfileRoot, 'claude-profile-b'),
    rows: [...BASE_CLAUDE_ROWS, ...claudeTurn('1', 'd0', 10, 'Other profile', 'Leak!')]
  })
  await reconciler.reconcile({
    record: otherProfile.view,
    journal: otherProfile.journal,
    logger: otherProfile.logger
  })
  expect(await readTexts(otherProfile.journal)).toEqual(['Initial prompt', 'Initial reply'])
})

it('preserves compaction ancestry and excludes foreign branches and sidechains', async () => {
  const { view, journal, logger } = await fixture.setupClaudeAtRestHarness({
    rows: [
      ...BASE_CLAUDE_ROWS,
      ...claudeTurn('-foreign', 'u0', 5, 'Foreign branch prompt', 'Foreign branch reply'),
      claudeRow('s1', 'd0', 7, {
        isSidechain: true,
        type: 'assistant',
        message: {
          id: 'msg-s1',
          role: 'assistant',
          content: [{ type: 'text', text: 'Sidechain' }],
          stop_reason: 'end_turn'
        }
      }),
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
  const { transcriptPath, view, journal, logger } = await fixture.setupClaudeAtRestHarness({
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

it('emits one divider across consecutive external turns or rewind+forward, and a fresh one after an Orca turn', async () => {
  const rows1 = [...BASE_CLAUDE_ROWS, ...claudeTurn('1', 'd0', 10, 'Ext 1', 'Ext reply 1')]
  const { transcriptPath, record, view, journal, logger } = await fixture.setupClaudeAtRestHarness({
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
  const rewound = await fixture.setupClaudeAtRestHarness({ sessionId: 'rewind-divider', rows: rw1 })
  await reconciler.reconcile({
    record: rewound.view,
    journal: rewound.journal,
    logger: rewound.logger
  })
  await writeClaudeRows(rewound.transcriptPath, [
    ...rw1,
    ...claudeTurn('-rw2', 'd-rw1', 13, 'Forward', 'Forward reply')
  ])
  await reconciler.reconcile({
    record: rewound.view,
    journal: rewound.journal,
    logger: rewound.logger
  })
  expect(await countStatuses(rewound.journal)).toBe(1)
})

it('skips at-rest reconciliation when an unmaterialized rewind fork replaces the active session', async () => {
  const { view, journal, logger } = await fixture.setupClaudeAtRestHarness({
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
  await createClaudeAtRestHistoryReconciler().reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toEqual(['Initial prompt', 'Initial reply'])
})

it('declines truncated, inode-replaced, and missing-anchor files without marking clean', async () => {
  const { root, transcriptPath, view, journal, logger } = await fixture.setupClaudeAtRestHarness({
    rows: BASE_CLAUDE_ROWS
  })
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
  const runningChat = await fixture.setupClaudeAtRestHarness({
    sessionId: 'running-turn-chat',
    withRunningTurn: true,
    rows: [...BASE_CLAUDE_ROWS, ...claudeTurn('1', 'd0', 10, 'Running', 'Finished reply')]
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  await reconciler.reconcile({
    record: runningChat.view,
    journal: runningChat.journal,
    logger: runningChat.logger
  })
  expect(
    readAgentJournalTurn((await runningChat.journal.reads.runningTurn())?.item.body)?.state
  ).toBe('running')

  const { view, journal, logger } = await fixture.setupClaudeAtRestHarness({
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
