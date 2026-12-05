import { serialize } from 'node:v8'
import { afterEach, expect, it } from 'vitest'
import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { ITEMS_BY_KIND_PREVIEW_ITEMS_BYTES } from './journal-items-by-kind-page'
import type { JournalSqlPointReadResult } from './journal-sql-point-read'
import {
  PREVIEW_TARGET,
  insertPreviewRow,
  previewJournalDatabase,
  previewJournalReads,
  wholeItemReads
} from './journal-preview-rows.test-support'

const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function message(itemId: string, sequence: number, role: 'user' | 'assistant', text: string) {
  const item: AgentJournalRenderItem = {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role, blocks: [{ type: 'text', text }] }
  }
  return item
}

it('pages previews within the reply budget, every row once in order, joining no text tail', async () => {
  const db = previewJournalDatabase()
  databases.push(db)
  const ids: string[] = []
  for (let index = 0; index < 300; index++) {
    // About 90 KiB of UTF-8 each, but 30k characters: sized by bytes, not length.
    const item = message(`row-${index}`, index + 1, 'user', '一'.repeat(30_000))
    insertPreviewRow(db, item)
    ids.push(item.itemId)
  }
  insertPreviewRow(db, message('tailed', 301, 'assistant', 'saved text'))
  ids.push('tailed')
  db.prepare(`INSERT INTO journal_text_tail(session_id,epoch,item_id,seq,text,saved_chars,
      folded_chars,saved_hash,skeleton) VALUES(?,?,'tailed',2,' and its tail',0,0,'','')`).run(
    PREVIEW_TARGET.sessionId,
    PREVIEW_TARGET.epoch
  )

  const replies: JournalSqlPointReadResult[] = []
  const reads = previewJournalReads(db, (reply) => replies.push(reply))
  const visited: AgentJournalRenderItem[] = []
  await reads.visitItems(
    { kinds: ['message'], outputs: 'preview' },
    (_id, _sequence, _body, _attribution, item) => visited.push(item)
  )

  expect(visited.map((item) => item.itemId)).toEqual(ids)
  expect(replies.length).toBeGreaterThan(1)
  for (const reply of replies) {
    if (reply.kind !== 'items-by-kind') {
      throw new Error(`unexpected ${reply.kind} reply`)
    }
    expect(reply.items.length).toBeGreaterThan(0)
    expect(Buffer.byteLength(JSON.stringify(reply.items), 'utf8')).toBeLessThanOrEqual(
      ITEMS_BY_KIND_PREVIEW_ITEMS_BYTES
    )
    expect(serialize({ type: 'point', id: 1, result: reply }).byteLength).toBeLessThanOrEqual(
      4 * 2 ** 20
    )
  }
  expect(visited.at(-1)).toMatchObject({
    revision: 1,
    body: { blocks: [{ type: 'text', text: 'saved text' }] }
  })

  // A whole visit of the same row joins its tail.
  const whole: AgentJournalRenderItem[] = []
  await wholeItemReads(reads).visitItems(
    { kinds: ['message'], outputs: 'preview' },
    (_id, _sequence, _body, _attribution, item) => whole.push(item)
  )
  expect(whole.at(-1)).toMatchObject({
    revision: 2,
    body: { blocks: [{ type: 'text', text: 'saved text and its tail' }] }
  })
})
