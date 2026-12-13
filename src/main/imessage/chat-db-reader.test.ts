import { copyFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { retryRead } from './imessage-retry'
import { disconnect } from './imessage-state'
import { connect, scan } from './chat-db-reader'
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

it('pauses durably on replacement', () => {
  const { reader, writer } = fixture()
  writer.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const path = `${reader.path}.copy`
  copyFileSync(reader.path, path)
  expect(() => scan({ ...reader, path }, start, () => {})).toThrow('IMESSAGE_PAUSED')
  expect(() => scan(reader, start, () => {})).toThrow('IMESSAGE_PAUSED')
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

it('resumes after a missing file and allows an explicit fresh connection after a durable pause', () => {
  const { reader, add, writer } = fixture()
  add('pending')
  expect(() =>
    retryRead(() => scan({ ...reader, path: `${reader.path}.missing` }, start, () => {}))
  ).toThrow('IMESSAGE_BUSY')
  expect(scan(reader, start, () => {}).accepted).toBe(1)
  writer.exec('DELETE FROM message WHERE ROWID=2')
  expect(() => scan(reader, start, () => {})).toThrow('IMESSAGE_PAUSED')
  disconnect(reader.state, reader.connection, reader.target)
  const next = connect(reader.state, reader.path, reader.target, start)
  expect(scan({ ...reader, connection: next }, start, () => {}).accepted).toBe(0)
})

it.each(['EPERM', 'EACCES'])('keeps the reader paused across restart after %s', (code) => {
  const { reader, add, restart } = fixture()
  add('pending')
  expect(() =>
    retryRead(() =>
      scan(reader, start, () => {
        throw Object.assign(new Error('permission denied'), { code })
      })
    )
  ).toThrow('IMESSAGE_PAUSED')
  restart()
  expect(() => scan(reader, start, () => {})).toThrow('IMESSAGE_PAUSED')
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
  expect(() => scan(restored, start, () => {})).toThrow('IMESSAGE_PAUSED')
  connect(reader.state, path, reader.target, start, reader.connection)
  const seen: string[] = []
  scan(restored, start, (row) => seen.push(row.text))
  scan(restored, start, (row) => seen.push(row.text))
  expect(seen).toEqual(['unread'])
})

it('keeps request keys but releases deleted row IDs for new messages on resume', () => {
  const { reader, writer, add } = fixture()
  add('original')
  expect(scan(reader, start, () => {}).accepted).toBe(1)
  writer.exec('DELETE FROM message WHERE ROWID=2; DELETE FROM chat_message_join WHERE message_id=2')
  expect(() => scan(reader, start, () => {})).toThrow('IMESSAGE_PAUSED')
  connect(reader.state, reader.path, reader.target, start, reader.connection)
  add('new')
  expect(scan(reader, start, () => {}).accepted).toBe(1)
  expect(scan(reader, start, () => {}).accepted).toBe(0)
  expect(reader.state.prepare('SELECT count(*) AS n FROM observed').get()?.n).toBe(2)
})
