import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  chat,
  turn
} from '../../../codex/structured/threads/codex-thread-catch-up-contract-test-fixture'
import { projectStructuredItemsToNativeChat } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { nativeChatRowsInDrawOrder } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-grouping'
import { nativeChatTurnMembership } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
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

it.each([
  ['completed', false, 'success', 'new'],
  ['completed', false, 'success', 'saved'],
  ['completed', false, 'success', 'saved before revision'],
  ['completed', false, 'success', 'imported'],
  ['completed', true, 'success', 'saved'],
  ['interrupted', true, 'cancellation', 'saved']
] as const)(
  'finishes a mid-turn import in the same journal (%s, final saved: %s, %s, second turn: %s)',
  async (status, finalSaved, outcome, secondTurn) => {
    const startedAt = 1_700_000_100
    const c = await chat(
      { now: (startedAt + (secondTurn === 'imported' ? 160 : 0)) * 1000 + 500 },
      CHILD
    )
    const items = [
      { type: 'userMessage', id: 'prompt', content: [{ type: 'text', text: 'question' }] },
      { type: 'agentMessage', id: 'progress', phase: 'commentary', text: 'working' },
      { type: 'agentMessage', id: 'final', phase: 'final_answer', text: 'finished' }
    ]
    const filePath = await writeIncompleteCodexRollout(
      root,
      CHILD,
      startedAt,
      items.slice(0, finalSaved ? 3 : 2),
      secondTurn === 'imported'
    )
    const result = await importLegacyTranscriptIntoJournal({
      ...request(filePath),
      journal: c.journal,
      fence: 1
    })
    expect(result.ok).toBe(true)
    const originalTurn = (await readTestJournalItems(c.journal)).find(
      (row) => row.body.kind === 'turn'
    )!
    const completed = { ...turn(1), status, items }
    const turns = [turn(0), completed, turn(2)]
    await c.reopen()
    await c.open([
      { ...completed, status: 'inProgress', items: items.slice(0, 2) },
      ...(secondTurn === 'new' ? [] : [turn(2)])
    ])
    const saved = await readTestJournalItems(c.journal)
    if (secondTurn !== 'new') {
      expect(await c.texts()).toContain('assistant:answer 2')
    }
    if (secondTurn === 'saved before revision') {
      // Conflicting start times let catch-up recover the reply before it can settle the turn.
      await c.open([
        {
          ...completed,
          startedAt: startedAt + 1,
          items: items.map((item) =>
            item.id === 'final' ? { ...item, text: 'first draft' } : item
          )
        },
        turn(2)
      ])
      expect(await c.texts()).toContain('assistant:first draft')
    }
    await c.open(turns, { returnedTurns: [completed] })
    const rows = await readTestJournalItems(c.journal)
    expect(rows.slice(0, saved.length).map((row) => row.itemId)).toEqual(
      saved.map((row) => row.itemId)
    )
    const messages = projectStructuredItemsToNativeChat(rows)
    const { drawOrder } = nativeChatTurnMembership(messages, { items: rows, submissions: [] })
    const displayed = nativeChatRowsInDrawOrder(messages, drawOrder)
    const notice = rows.find(
      (row) => row.body.kind === 'status' && row.body.presentation === 'continued-outside'
    )
    expect(
      displayed.flatMap((message) =>
        message.id === notice?.itemId
          ? ['(continued outside)']
          : message.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      )
    ).toEqual([
      'question',
      'working',
      'finished',
      ...(secondTurn === 'imported' ? [] : ['(continued outside)']),
      'ask 2',
      'answer 2'
    ])
    expect(
      rows.filter((row) => row.body.kind === 'turn' && row.body.turnId === 'turn-1')
    ).toMatchObject([
      {
        itemId: originalTurn.itemId,
        body: { outcome, completedAt: (startedAt + 50) * 1000 }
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
