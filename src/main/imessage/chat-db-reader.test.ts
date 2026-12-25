import { expect, it, vi } from 'vitest'
import { retryRead } from './imessage-retry'
import { scan } from './chat-db-reader'
import { fixture, rich, start } from './self-chat.test-fixture'
import { decodeBody } from './text-codec'

vi.mock('./imessage-switch', () => ({ requireIMessageHost: () => {} }))

it('only reads fresh verified text and recovers a late WAL join once across restart', () => {
  const { reader, writer, add, restart } = fixture()
  const messages: string[] = []
  const read = () =>
    scan(reader, start, (row) => {
      messages.push(row.text)
    })
  add('late', 1, start, false)
  add('outsider', 0)
  add('other service')
  add('wrong account')
  add('reaction')
  add('old import', 0, start - 1000)
  add(rich('“hi”\n🍏'), 0)
  writer.exec(`UPDATE message SET handle_id=2 WHERE ROWID=3;
 UPDATE message SET service='SMS' WHERE ROWID=4;
 UPDATE message SET destination_caller_id='other@example.test' WHERE ROWID=5;
 UPDATE message SET associated_message_type=2000 WHERE ROWID=6`)
  for (let i = 0; i < 70; i++) {
    const id = add('unrelated')
    writer.prepare('UPDATE chat_message_join SET chat_id=2 WHERE message_id=?').run(id)
  }
  read()
  restart()
  writer.exec('INSERT INTO chat_message_join VALUES(1,2)')
  read()
  read()
  expect(messages).toEqual(['“hi”\n🍏', 'late'])
})

it('rejects malformed rich text without extracting partial commands', () => {
  const frame = rich('run this')
  expect(decodeBody(null, frame.subarray(0, -9))).toBeNull()
  expect(decodeBody(null, Buffer.concat([Buffer.from('noise'), frame]))).toBeNull()
  expect(decodeBody(null, Buffer.alloc(262145))).toBeNull()
  expect(decodeBody(Buffer.from([0xff]), frame)).toBeNull()
})

it('rolls back extended SQLite busy and locked errors without losing the delivery', () => {
  const { reader, add, restart } = fixture()
  add('pending')
  const faults = [261, 517, 262]
  const result = retryRead(() =>
    scan(reader, start, () => {
      const errcode = faults.shift()
      if (errcode) {
        throw Object.assign(new Error('locked'), { errcode })
      }
    })
  )
  expect(result.accepted).toBe(1)
  restart()
  expect(scan(reader, start, () => {}).accepted).toBe(0)
})

it('revalidates a replacement database and retains unread rows after the previous cursor', () => {
  const { reader, add } = fixture()
  add('seen')
  expect(scan(reader, start, () => {}).accepted).toBe(1)
  const replacement = fixture()
  replacement.add('seen')
  replacement.add('unread')
  const { path } = replacement.reader
  const restored = { ...reader, path }
  const seen: string[] = []
  scan(restored, start, (row) => seen.push(row.text))
  scan(restored, start, (row) => seen.push(row.text))
  expect(seen).toEqual(['unread'])
})
