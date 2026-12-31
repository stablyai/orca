import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  chat,
  turn
} from '../../../codex/structured/threads/codex-thread-catch-up-contract-test-fixture'
import { readTestJournalItems } from '../chat-reads/journal-observation.test-support'
import { writeCodexHistoryFixture, writeIncompleteCodexRollout } from './codex-history-test-fixture'
import {
  importLegacyTranscriptIntoJournal,
  prepareLegacyTranscriptImport
} from './journal-legacy-import'

const PARENT = '01a17c7f-6f58-7a73-b87a-a8702ff2da17'
const CHILD = '01a17c81-30d1-72f0-b84e-002ddfe6fd47'
const MIDDLE = '01a17c80-30d1-72f0-b84e-002ddfe6fd47'
let root: string
beforeEach(async () => {
  const account = await mkdtemp(join(tmpdir(), 'orca-codex-lineage-'))
  root = join(account, 'sessions')
  await mkdir(root)
  await mkdir(join(account, 'archived_sessions'))
})
afterEach(async () => {
  await rm(dirname(root), { recursive: true, force: true })
})

function request(filePath: string) {
  return {
    agent: 'codex' as const,
    sessionId: CHILD,
    options: {
      filePath,
      codexSessionsDirs: [root],
      source: { providerSessionId: CHILD, workspaceCwd: '/workspace' }
    }
  }
}

const TURN_START = 1_700_000_100
const TURN_ITEMS = [
  { type: 'userMessage', id: 'prompt', content: [{ type: 'text', text: 'question' }] },
  { type: 'agentMessage', id: 'progress', phase: 'commentary', text: 'working' },
  { type: 'agentMessage', id: 'final', phase: 'final_answer', text: 'finished' }
]
const FINISHED_TURN = { ...turn(1), items: TURN_ITEMS }
const RUNNING_TURN = { ...FINISHED_TURN, status: 'inProgress', items: TURN_ITEMS.slice(0, 2) }

/** A chat imported while turn 1 was still running in Codex. */
async function importedMidTurn(finalSaved: boolean, secondImported: boolean) {
  const c = await chat({ now: (TURN_START + (secondImported ? 160 : 0)) * 1000 + 500 }, CHILD)
  const filePath = await writeIncompleteCodexRollout(
    root,
    CHILD,
    TURN_START,
    TURN_ITEMS.slice(0, finalSaved ? 3 : 2),
    secondImported
  )
  const result = await importLegacyTranscriptIntoJournal({
    ...request(filePath),
    journal: c.journal,
    fence: 1
  })
  expect(result.ok).toBe(true)
  await c.reopen()
  return c
}

it.each([
  ['completed', false, 'success', true],
  ['completed', false, 'success', false],
  ['completed', true, 'success', true],
  ['interrupted', true, 'cancellation', true]
] as const)(
  'finishes the newest imported turn once (%s, final saved: %s, %s, second turn follows: %s)',
  async (status, finalSaved, outcome, secondFollows) => {
    const c = await importedMidTurn(finalSaved, false)
    const originalTurn = (await readTestJournalItems(c.journal)).find(
      (row) => row.body.kind === 'turn'
    )!
    await c.open([RUNNING_TURN])
    const completed = { ...FINISHED_TURN, status }
    const turns = [turn(0), completed, ...(secondFollows ? [turn(2)] : [])]
    await c.open(turns, { returnedTurns: [completed] })
    const rows = await readTestJournalItems(c.journal)
    expect(await c.texts()).toEqual([
      'user:question',
      'assistant:working',
      'assistant:finished',
      ...(secondFollows ? ['(continued-outside)', 'user:ask 2', 'assistant:answer 2'] : [])
    ])
    expect(
      rows.filter((row) => row.body.kind === 'turn' && row.body.turnId === 'turn-1')
    ).toMatchObject([
      {
        itemId: originalTurn.itemId,
        body: { outcome, completedAt: (TURN_START + 50) * 1000 }
      }
    ])
    expect(
      rows.filter(
        (row) =>
          row.turnScope?.kind === 'turn' &&
          row.turnScope.turnItemId === originalTurn.itemId &&
          row.body.kind === 'message'
      )
    ).toHaveLength(3)
    await c.reopen()
    await c.open(turns)
    expect(await readTestJournalItems(c.journal)).toEqual(rows)
  }
)

it.each(['saved', 'imported'] as const)(
  'keeps the newest answer last when a later turn was already %s',
  async (secondTurn) => {
    const c = await importedMidTurn(false, secondTurn === 'imported')
    await c.open([RUNNING_TURN, turn(2)])
    const rows = await readTestJournalItems(c.journal)
    expect((await c.texts()).at(-1)).toBe('assistant:answer 2')
    await c.open([FINISHED_TURN, turn(2)], { returnedTurns: [FINISHED_TURN] })
    expect(await readTestJournalItems(c.journal)).toEqual(rows)
    expect((await c.journal.reads.statusState()).summary.lastAssistantMessage).toBe('answer 2')
  }
)

it.each(['active', 'archive', 'compressed'] as const)(
  'imports %s ancestor prefixes oldest first and excludes later turns',
  async (location) => {
    const parent = await writeCodexHistoryFixture(root, PARENT, ['sky'], undefined, MIDDLE)
    const middle = await writeCodexHistoryFixture(root, MIDDLE, ['leaves'], parent.position)
    const child = await writeCodexHistoryFixture(root, CHILD, ['ice'], middle.position)
    const later = await writeCodexHistoryFixture(root, '01a17c82-30d1-72f0-b84e-002ddfe6fd47', [
      'S1'
    ])
    await appendFile(
      parent.filePath,
      `${later.records
        .slice(1)
        .map((record, index) =>
          JSON.stringify({ ...record, ordinal: parent.position.end_ordinal_exclusive + index })
        )
        .join('\n')}\n`
    )
    if (location !== 'active') {
      const archived = join(dirname(root), 'archived_sessions', basename(parent.filePath))
      if (location === 'compressed') {
        await writeFile(`${archived}.zst`, zstdCompressSync(await readFile(parent.filePath)))
        await rm(parent.filePath)
      } else {
        await rename(parent.filePath, archived)
      }
    }
    const result = await prepareLegacyTranscriptImport(request(child.filePath))
    expect(result.ok && result.items.map((item) => item.body)).toMatchObject([
      { blocks: [{ text: 'sky' }] },
      { blocks: [{ text: 'sky answer' }] },
      { blocks: [{ text: 'leaves' }] },
      { blocks: [{ text: 'leaves answer' }] },
      { blocks: [{ text: 'ice' }] },
      { blocks: [{ text: 'ice answer' }] }
    ])
  }
)

it('imports a chat whose message holds more image bytes than one record may, up to its exact end', async () => {
  const parent = await writeCodexHistoryFixture(root, PARENT, ['sky', 'look', 'after'])
  const image_url = `data:image/png;base64,${'iVBORw0K'.repeat(1.5 * 1024 * 1024)}`
  const serialized = (await readFile(parent.filePath, 'utf8')).replaceAll(
    /\{"type":"(?:input_)?text","text":"look"\}/g,
    (text) =>
      `{"type":"input_image","image_url":"${image_url}"},${text},{"type":"input_image","image_url":"${image_url}"},{"type":"input_text","text":"é😀"}`
  )
  await writeFile(parent.filePath, serialized)
  const child = await writeCodexHistoryFixture(root, CHILD, ['ice'], {
    ...parent.position,
    end_byte_offset: Buffer.byteLength(serialized)
  })
  const result = await prepareLegacyTranscriptImport(request(child.filePath))
  const emptied = { type: 'image-ref', url: 'data:image/png;base64,' }
  expect(result.ok && result.items.map((item) => item.body)).toMatchObject([
    { blocks: [{ text: 'sky' }] },
    { blocks: [{ text: 'sky answer' }] },
    { blocks: [emptied, { text: 'look' }, emptied, { text: 'é😀' }] },
    { blocks: [{ text: 'look answer' }] },
    { blocks: [{ text: 'after' }] },
    { blocks: [{ text: 'after answer' }] },
    { blocks: [{ text: 'ice' }] },
    { blocks: [{ text: 'ice answer' }] }
  ])
})

it('imports a prompt whose image has only a Codex file id', async () => {
  const chat = await writeCodexHistoryFixture(root, CHILD, ['look'])
  const serialized = (await readFile(chat.filePath, 'utf8')).replace(
    '{"type":"text","text":"look"}',
    '{"type":"image","file_id":"file-synthetic-example"}'
  )
  await writeFile(chat.filePath, serialized)
  const result = await prepareLegacyTranscriptImport(request(chat.filePath))
  expect(result.ok && result.items.map((item) => item.body)).toMatchObject([
    { role: 'user', blocks: [{ type: 'image-ref' }] },
    { role: 'assistant', blocks: [{ text: 'look answer' }] }
  ])
  expect(JSON.stringify(result)).not.toContain('file-synthetic-example')
})

it('preserves the summary on duplicate paginated completions without carrying it to another turn', async () => {
  const { filePath, records } = await writeCodexHistoryFixture(root, CHILD, [])
  const marker = (turn: string) => ({
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      thread_id: CHILD,
      turn_id: turn,
      item: { type: 'ContextCompaction', id: `c-${turn}` }
    }
  })
  const rows = [
    records[0],
    {
      timestamp: '2026-12-10T00:00:00Z',
      ordinal: 1,
      type: 'compacted',
      payload: {
        message: 'Keep local dates.',
        replacement_history: [{ message: 'x'.repeat(16 * 1024 * 1024) }]
      }
    },
    marker('t1'),
    marker('t1'),
    marker('t2')
  ]
  await writeFile(
    filePath,
    `${rows.map((row, ordinal) => JSON.stringify({ ...row, ordinal })).join('\n')}\n`
  )
  const result = await prepareLegacyTranscriptImport(request(filePath))
  expect(
    result.ok && result.items.map(({ body }) => body.kind === 'status' && body.compaction?.summary)
  ).toEqual(['Keep local dates.', undefined])
})
