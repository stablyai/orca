import { appendFile } from 'node:fs/promises'
import { afterEach, expect, it } from 'vitest'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/journal-observation.test-support'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { createClaudeAtRestHistoryReconciler } from './claude-at-rest-history'
import {
  BASE_CLAUDE_ROWS,
  TEST_PROVIDER,
  claudeReply,
  readTexts,
  claudePrompt,
  claudeRepeatedReply,
  claudeRow,
  claudeTurn,
  cleanupClaudeAtRestHarnesses,
  setupClaudeAtRestHarness
} from './claude-at-rest-history.test-fixture'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'

afterEach(cleanupClaudeAtRestHarnesses)

async function session(options: Parameters<typeof setupClaudeAtRestHarness>[0]) {
  const { transcriptPath, view, journal, logger, configDir } =
    await setupClaudeAtRestHarness(options)
  const append = (rows: Record<string, unknown>[]) =>
    appendFile(transcriptPath, rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
  let leafUuid = 'a0'
  const resume = (maxBytes?: number) =>
    catchUpClaudeTranscript({
      sessionId: view.sessionId,
      providerSessionId: TEST_PROVIDER,
      leafUuid,
      maxBytes,
      newestWindow: (leaf) => {
        leafUuid = leaf
      },
      claudeConfigDir: configDir,
      transcriptPath,
      sink: createAtRestHistorySink(journal, view.currentFence),
      skipEmptyCommit: true
    })
  return { journal, view, logger, append, resume, leaf: () => leafUuid }
}

it('recovers whole turns after a gap once and resumes from the last recovered row', async () => {
  const { view, journal, logger, append, resume, leaf } = await session({
    initialReplyUuid: 'block:msg-a0:0'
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
  expect(leaf()).toBe('d2')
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

it('does not advance past an interrupted turn that has fallen outside the read window', async () => {
  const rows = [...BASE_CLAUDE_ROWS, claudePrompt('prompt', 'd0', 4, 'Long answer')]
  let parent = 'prompt'
  for (let i = 1; i <= 1022; i++) {
    const id = `part-${i}`
    rows.push(claudeReply(id, parent, i + 5, `Part ${i}`, i === 1022 ? 'end_turn' : null))
    parent = id
  }
  const { journal, append, resume, leaf } = await session({ rows })
  const write = journal.appendSteps.bind(journal)
  const before = journal.cursor()
  journal.appendSteps = (...args) => {
    if (journal.cursor().sequence !== before.sequence) {
      throw new Error('interrupted')
    }
    return write(...args)
  }
  expect(await resume()).toBe(false)
  journal.appendSteps = write
  expect((await readTexts(journal)).at(-1)).toBe('Part 1021')

  await append(claudeTurn('late', parent, 2000, 'Next', 'Later'))
  expect(await resume(2048)).toBe(false)
  expect(leaf()).toBe('a0')
  expect(await resume()).toBe(true)
  expect((await readTexts(journal)).slice(-3)).toEqual(['Part 1022', 'Next', 'Later'])
  expect(await resume(2048)).toBe(true)
  expect(leaf()).toBe('dlate')
})
