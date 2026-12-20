import { appendFile } from 'node:fs/promises'
import { afterEach, expect, it } from 'vitest'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/journal-observation.test-support'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { createClaudeAtRestHistoryReconciler } from './claude-at-rest-history'
import {
  TEST_PROVIDER,
  claudePrompt,
  claudeRepeatedReply,
  claudeRow,
  claudeTurn,
  cleanupClaudeAtRestHarnesses,
  setupClaudeAtRestHarness
} from './claude-at-rest-history.test-fixture'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'

afterEach(cleanupClaudeAtRestHarnesses)

it('recovers whole turns after a gap once and resumes from the last recovered row', async () => {
  const { transcriptPath, view, journal, logger, configDir } = await setupClaudeAtRestHarness({
    initialReplyUuid: 'block:msg-a0:0'
  })
  const append = (rows: Record<string, unknown>[]) =>
    appendFile(transcriptPath, rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
  let leafUuid = 'a0'
  const resume = () =>
    catchUpClaudeTranscript({
      sessionId: view.sessionId,
      providerSessionId: TEST_PROVIDER,
      leafUuid,
      newestWindow: (leaf) => {
        leafUuid = leaf
      },
      claudeConfigDir: configDir,
      transcriptPath,
      sink: createAtRestHistorySink(journal, view.currentFence),
      skipEmptyCommit: true
    })
  const contents = async () =>
    (await readTestJournalItems(journal)).flatMap(({ body }) => {
      if (body.kind === 'message') {
        return body.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []))
      }
      return body.kind === 'status' && body.presentation ? [body.presentation] : []
    })
  await append([
    ...claudeTurn('1', 'd0', 10, 'x'.repeat(17 * 1024 * 1024), 'Reply with no visible prompt'),
    claudePrompt('u2', 'd1', 20, 'Second prompt'),
    claudeRepeatedReply('a2', 'u2', 21, 'Second reply'),
    claudeRow('d2', 'a2', 22, { type: 'system', subtype: 'turn_duration', durationMs: 1500 })
  ])
  await createClaudeAtRestHistoryReconciler().reconcile({ record: view, journal, logger })
  const recovered = [
    'Initial prompt',
    'Initial reply',
    'continued-outside-partial',
    'Second prompt',
    'Second reply'
  ]
  expect(await contents()).toEqual(recovered)

  const before = journal.cursor()
  expect(await resume()).toBe(true)
  expect(leafUuid).toBe('d2')
  expect(journal.cursor()).toEqual(before)
  await append(claudeTurn('3', 'd2', 30, 'Third prompt', 'Third reply'))
  expect(await resume()).toBe(true)
  expect(await contents()).toEqual([
    ...recovered,
    'continued-outside',
    'Third prompt',
    'Third reply'
  ])
})
