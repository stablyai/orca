import { mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import { createClaudeAtRestHistoryReconciler } from './claude-at-rest-history'
import {
  BASE_CLAUDE_ROWS,
  claudePrompt,
  claudeReply,
  claudeRow,
  claudeTurnEnded,
  cleanupClaudeAtRestHarnesses,
  messageTexts,
  readJournalItems,
  setupClaudeAtRestHarness,
  TEST_NOW,
  TEST_PROVIDER
} from './claude-at-rest-history.test-fixture'

const extraRoots: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await cleanupClaudeAtRestHarnesses()
  for (const dir of extraRoots.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

it('appends completed external terminal turns and avoids double settlement on subsequent normal resume', async () => {
  const { configDir, launchDirectory, view, journal, logger } = await setupClaudeAtRestHarness({
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u1', 'd0', 10, 'Continue from terminal'),
      claudeReply('a1', 'u1', 11, 'Completed in terminal'),
      claudeTurnEnded('d1', 'a1', 12)
    ]
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  await reconciler.reconcile({ record: view, journal, logger })

  const afterAtRest = await readJournalItems(journal)
  expect(messageTexts(afterAtRest)).toEqual([
    'Initial prompt',
    'Initial reply',
    'Continue from terminal',
    'Completed in terminal'
  ])
  expect(afterAtRest.filter((item) => item.body.kind === 'status')).toHaveLength(1)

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
  const afterResume = await readJournalItems(journal)
  expect(afterResume.filter((item) => item.body.kind === 'status')).toHaveLength(1)
})

it('preserves project and profile isolation', async () => {
  const reconciler = createClaudeAtRestHistoryReconciler()
  const otherProject = await setupClaudeAtRestHarness({
    sessionId: 'project-isolated',
    launchDirectory: '/tmp/repo-alpha',
    transcriptCwd: '/tmp/repo-beta',
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u1', 'd0', 10, 'Other project'),
      claudeReply('a1', 'u1', 11, 'Leak!')
    ]
  })
  await reconciler.reconcile({
    record: otherProject.view,
    journal: otherProject.journal,
    logger: otherProject.logger
  })
  expect(messageTexts(await readJournalItems(otherProject.journal))).toEqual([
    'Initial prompt',
    'Initial reply'
  ])

  const otherProfileRoot = await mkdtemp(join(tmpdir(), 'orca-claude-profile-b-'))
  extraRoots.push(otherProfileRoot)
  const otherProfile = await setupClaudeAtRestHarness({
    sessionId: 'profile-isolated',
    transcriptHome: join(otherProfileRoot, 'claude-profile-b'),
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u1', 'd0', 10, 'Other profile'),
      claudeReply('a1', 'u1', 11, 'Leak!')
    ]
  })
  await reconciler.reconcile({
    record: otherProfile.view,
    journal: otherProfile.journal,
    logger: otherProfile.logger
  })
  expect(messageTexts(await readJournalItems(otherProfile.journal))).toEqual([
    'Initial prompt',
    'Initial reply'
  ])
})

it('preserves compaction ancestry and excludes foreign branches and sidechains', async () => {
  const { view, journal, logger } = await setupClaudeAtRestHarness({
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u-foreign', 'u0', 5, 'Foreign branch prompt'),
      claudeReply('a-foreign', 'u-foreign', 6, 'Foreign branch reply'),
      claudeRow('s1', 'd0', 7, {
        isSidechain: true,
        type: 'assistant',
        message: {
          id: 'msg-sidechain',
          role: 'assistant',
          content: [{ type: 'text', text: 'Sidechain text' }],
          stop_reason: 'end_turn'
        }
      }),
      claudeRow('c1', null, 8, {
        logicalParentUuid: 'd0',
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted'
      }),
      claudePrompt('u2', 'c1', 10, 'After compaction'),
      claudeReply('a2', 'u2', 11, 'Compacted reply'),
      claudeTurnEnded('d2', 'a2', 12)
    ]
  })
  await createClaudeAtRestHistoryReconciler().reconcile({ record: view, journal, logger })

  const texts = messageTexts(await readJournalItems(journal))
  expect(texts).toContain('After compaction')
  expect(texts).toContain('Compacted reply')
  expect(texts).not.toContain('Foreign branch prompt')
  expect(texts).not.toContain('Sidechain text')
})

it('declines incomplete turns and partial JSONL, leaving dirty so next demand retries', async () => {
  const { transcriptPath, view, journal, logger } = await setupClaudeAtRestHarness({
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u1', 'd0', 10, 'Still running in terminal'),
      claudeReply('a1', 'u1', 11, 'Halfway through...', null)
    ]
  })
  const reconciler = createClaudeAtRestHistoryReconciler()

  await reconciler.reconcile({ record: view, journal, logger })
  expect(messageTexts(await readJournalItems(journal))).toEqual(['Initial prompt', 'Initial reply'])

  const partial = `${BASE_CLAUDE_ROWS.map((e) => JSON.stringify(e)).join('\n')}\n${JSON.stringify(claudePrompt('u1', 'd0', 10, 'Partial'))}\n{"uuid":"a1"`
  await writeFile(transcriptPath, partial)
  await reconciler.reconcile({ record: view, journal, logger })
  expect(messageTexts(await readJournalItems(journal))).toEqual(['Initial prompt', 'Initial reply'])

  const complete = [
    ...BASE_CLAUDE_ROWS,
    claudePrompt('u1', 'd0', 10, 'Finished in terminal'),
    claudeReply('a1', 'u1', 11, 'Now complete'),
    claudeTurnEnded('d1', 'a1', 12)
  ]
  await writeFile(transcriptPath, `${complete.map((e) => JSON.stringify(e)).join('\n')}\n`)
  await reconciler.reconcile({ record: view, journal, logger })
  expect(reconciler.cacheSize).toBe(1)
  expect(messageTexts(await readJournalItems(journal))).toContain('Now complete')
})

it('syncs completed terminal turns that end with a local slash command (/exit)', async () => {
  const { view, journal, logger } = await setupClaudeAtRestHarness({
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u1', 'd0', 10, 'Work in terminal'),
      claudeReply('a1', 'u1', 11, 'Done before exit'),
      claudeTurnEnded('d1', 'a1', 12),
      claudePrompt('u-exit', 'd1', 13, '<command-name>/exit</command-name>'),
      claudePrompt('u-exit-out', 'u-exit', 14, '<local-command-stdout>Bye!</local-command-stdout>')
    ]
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(reconciler.cacheSize).toBe(1)
  expect(messageTexts(await readJournalItems(journal))).toContain('Done before exit')
})

it('declines truncated, inode-replaced, and missing-anchor files without marking clean', async () => {
  const { root, transcriptPath, view, journal, logger } = await setupClaudeAtRestHarness({
    rows: BASE_CLAUDE_ROWS
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(reconciler.cacheSize).toBe(1)

  await writeFile(transcriptPath, `${JSON.stringify(claudePrompt('u0', null, 0, 'Short'))}\n`)
  const bump = new Date(TEST_NOW + 50_000)
  await utimes(transcriptPath, bump, bump)
  await reconciler.reconcile({ record: view, journal, logger })
  expect(messageTexts(await readJournalItems(journal))).toEqual(['Initial prompt', 'Initial reply'])

  const replacementPath = join(root, 'replacement.jsonl')
  const replacementRows = [
    ...BASE_CLAUDE_ROWS,
    claudePrompt('u1', 'd0', 10, 'Replaced inode prompt'),
    claudeReply('a1', 'u1', 11, 'Replaced inode reply'),
    claudeTurnEnded('d1', 'a1', 12)
  ]
  await writeFile(replacementPath, `${replacementRows.map((e) => JSON.stringify(e)).join('\n')}\n`)
  await rename(replacementPath, transcriptPath)
  await reconciler.reconcile({ record: view, journal, logger })
  expect(messageTexts(await readJournalItems(journal))).toEqual(['Initial prompt', 'Initial reply'])

  reconciler.forget(view.sessionId)
  const noAnchor = [
    claudePrompt('u-new', null, 10, 'No anchor'),
    claudeReply('a-new', 'u-new', 11, 'No anchor reply'),
    claudeTurnEnded('d-new', 'a-new', 12)
  ]
  await writeFile(transcriptPath, `${noAnchor.map((e) => JSON.stringify(e)).join('\n')}\n`)
  await reconciler.reconcile({ record: view, journal, logger })
  expect(messageTexts(await readJournalItems(journal))).toEqual(['Initial prompt', 'Initial reply'])
})

it('never repairs a running turn during at-rest reconciliation', async () => {
  const { view, journal, logger } = await setupClaudeAtRestHarness({
    withRunningTurn: true,
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u1', 'd0', 10, 'Running turn prompt'),
      claudeReply('a1', 'u1', 11, 'Finished reply'),
      claudeTurnEnded('d1', 'a1', 12)
    ]
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  await reconciler.reconcile({ record: view, journal, logger })

  const running = await journal.reads.runningTurn()
  expect(running).not.toBeNull()
  expect(readAgentJournalTurn(running?.item.body)?.state).toBe('running')
})

it('does not cache transient write failures as declined so the next demand retries', async () => {
  const { view, journal, logger } = await setupClaudeAtRestHarness({
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u1', 'd0', 10, 'Retry after transient'),
      claudeReply('a1', 'u1', 11, 'Recovered reply'),
      claudeTurnEnded('d1', 'a1', 12)
    ]
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  const appendSpy = vi
    .spyOn(journal, 'appendSteps')
    .mockRejectedValueOnce(new Error('transient-sqlite-busy'))

  await reconciler.reconcile({ record: view, journal, logger })
  expect(reconciler.cacheSize).toBe(0)
  expect(messageTexts(await readJournalItems(journal))).toEqual(['Initial prompt', 'Initial reply'])

  appendSpy.mockRestore()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(reconciler.cacheSize).toBe(1)
  expect(messageTexts(await readJournalItems(journal))).toContain('Recovered reply')
})
