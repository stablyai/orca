import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { onTestFinished } from 'vitest'
import { connect, type Reader } from './chat-db-reader'
import { openIMessageState } from './imessage-state'

export const start = Date.UTC(2026, 11, 1)
const address = 'self@example.test'
const target = { address, chatGuid: 'iMessage;-;self@example.test', accountId: 'example-account' }

export function fixture() {
  const dir = mkdtempSync(join(tmpdir(), '.imessage-test-'))
  const path = join(dir, 'chat.db')
  const writer = new DatabaseSync(path)
  writer.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE handle(id,service);
    CREATE TABLE chat(guid,chat_identifier,service_name,style,account_login);
    CREATE TABLE chat_handle_join(chat_id,handle_id);
    CREATE TABLE chat_message_join(chat_id,message_id);
    CREATE TABLE attachment(guid,filename,uti,mime_type,transfer_state DEFAULT 5,is_outgoing DEFAULT 1,transfer_name,total_bytes DEFAULT 0);
    CREATE TABLE message_attachment_join(message_id,attachment_id);
    CREATE TABLE message(guid,text,attributedBody,handle_id DEFAULT 1,service DEFAULT 'iMessage',
      account DEFAULT 'E:self@example.test',destination_caller_id DEFAULT 'self@example.test',date,is_from_me,
      error DEFAULT 0,is_sent DEFAULT 0,is_delivered DEFAULT 0,
      associated_message_type DEFAULT 0,item_type DEFAULT 0,group_action_type DEFAULT 0,
      date_edited DEFAULT 0,cache_has_attachments DEFAULT 0,balloon_bundle_id);
    INSERT INTO handle VALUES ('self@example.test','iMessage'),('outsider@example.test','iMessage');
    INSERT INTO chat VALUES ('iMessage;-;self@example.test','self@example.test','iMessage',45,'E:self@example.test');
    INSERT INTO chat_handle_join VALUES (1,1);
  `)
  let sequence = 0
  function add(text: string | Uint8Array, fromMe = 1, at = start, linked = true) {
    const result = writer
      .prepare('INSERT INTO message(guid,text,attributedBody,date,is_from_me) VALUES(?,?,?,?,?)')
      .run(
        `g${++sequence}`,
        typeof text === 'string' ? text : null,
        typeof text === 'string' ? null : text,
        BigInt(at - Date.UTC(2001, 0, 1)) * 1000000n,
        fromMe
      )
    const id = Number(result.lastInsertRowid)
    if (linked) {
      writer.prepare('INSERT INTO chat_message_join VALUES(1,?)').run(id)
    }
    return id
  }
  function addAttachment(
    name: string,
    opts: {
      fromMe?: number
      at?: number
      isSent?: number
      isDelivered?: number
      error?: number
      transferState?: number
    } = {}
  ) {
    const at = opts.at ?? start
    const msg = writer
      .prepare(
        `INSERT INTO message(guid,text,attributedBody,date,is_from_me,error,is_sent,is_delivered,cache_has_attachments)
         VALUES(?,NULL,NULL,?,?,?,?,?,1)`
      )
      .run(
        `g${++sequence}`,
        BigInt(at - Date.UTC(2001, 0, 1)) * 1000000n,
        opts.fromMe ?? 1,
        opts.error ?? 0,
        opts.isSent ?? 1,
        opts.isDelivered ?? 0
      )
    const msgId = Number(msg.lastInsertRowid)
    writer.prepare('INSERT INTO chat_message_join VALUES(1,?)').run(msgId)
    const att = writer
      .prepare('INSERT INTO attachment(guid,filename,transfer_state,transfer_name) VALUES(?,?,?,?)')
      .run(`a${sequence}`, `~/Library/Messages/Attachments/${name}`, opts.transferState ?? 5, name)
    writer
      .prepare('INSERT INTO message_attachment_join VALUES(?,?)')
      .run(msgId, Number(att.lastInsertRowid))
    return msgId
  }
  function addPhoto(caption: string | Buffer, fromMe: number, at: number, mime = 'image/png') {
    const id = add(caption, fromMe, at)
    const file = writer.prepare('INSERT INTO attachment(mime_type) VALUES(?)').run(mime)
    writer
      .prepare('INSERT INTO message_attachment_join VALUES(?,?)')
      .run(id, Number(file.lastInsertRowid))
    writer.prepare('UPDATE message SET cache_has_attachments=1 WHERE ROWID=?').run(id)
    return id
  }
  add('history')
  const state = openIMessageState(dir)
  const reader: Reader = { path, target, state, connection: connect(state, path, target, start) }
  function restart() {
    reader.state.close()
    reader.state = openIMessageState(dir)
  }
  onTestFinished(() => {
    reader.state.close()
    writer.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { reader, writer, add, addAttachment, addPhoto, restart }
}

export function rich(text: string) {
  const payload = Buffer.from(text)
  return Buffer.concat([
    Buffer.from(
      '040b73747265616d747970656481e803840140848484124e5341747472696275746564537472696e67008484084e534f626a656374008592848484084e53537472696e67019484012b',
      'hex'
    ),
    Buffer.from([payload.length]),
    payload,
    Buffer.from([0x86, 0x84, 2, 105, 73, 1, 0, 0x86])
  ])
}
