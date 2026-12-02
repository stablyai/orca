import { expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { allowTerminalMailAfterIdle, readSteerableTerminalMail } from './terminal-mail-steering'

it('seeks past idle-only mail once and sees earlier mail released at rest', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const mailbox = 'dispatch:terminal'
    db.insertMessages(
      Array.from({ length: 25 }, () => ({ from: 'sender', to: mailbox, subject: 'already pushed' }))
    )
    db.db
      .prepare("UPDATE messages SET delivered_at = datetime('now') WHERE to_handle = ?")
      .run(mailbox)
    const first = db.insertMessage({
      from: 'sender',
      to: mailbox,
      subject: 'wait for idle',
      waitForTerminalIdle: true
    })
    db.insertMessages(
      Array.from({ length: 999 }, () => ({
        from: 'sender',
        to: mailbox,
        subject: 'wait for idle',
        waitForTerminalIdle: true
      }))
    )
    const page = db.db.prepare(`
      SELECT id, sequence, terminal_idle_mailbox FROM messages INDEXED BY idx_messages_unread_current_inbox
      WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery' AND sequence > ?
        AND subject <> 'already pushed'
      ORDER BY sequence LIMIT 25
    `)
    let rowsRead = 0
    const read = () =>
      readSteerableTerminalMail(
        db.db,
        mailbox,
        () => 'role',
        (after) => {
          const rows = page.all(mailbox, after)
          rowsRead += rows.length
          return rows
        }
      )
    for (let repeat = 0; repeat < 120; repeat++) {
      expect(read()).toEqual([])
    }
    expect(rowsRead).toBe(1000)

    const ordinary = db.insertMessage({ from: 'sender', to: mailbox, subject: 'arrives now' })
    expect(read().map((row) => row.id)).toEqual([ordinary.id])
    expect(rowsRead).toBe(1001)

    db.db.prepare('UPDATE messages SET pointer_enter_pending = 1 WHERE id = ?').run(ordinary.id)
    db.db
      .prepare(
        "UPDATE messages SET pointer_enter_pending = 0, delivered_at = datetime('now') WHERE id = ?"
      )
      .run(ordinary.id)
    expect(read().map((row) => row.id)).toEqual([ordinary.id])
    expect(rowsRead).toBe(1002)

    expect(db.getUnreadMessages(mailbox, undefined, { eligibleOnly: true }).at(-1)?.id).toBe(
      ordinary.id
    )
    expect(db.getUnreadMessages(mailbox, undefined, { eligibleOnly: true })).toHaveLength(26)
    expect(allowTerminalMailAfterIdle(db.db, mailbox, 25)).toBe(true)
    expect(read()[0]?.id).toBe(first.id)
    expect(db.getUnreadMessages(mailbox, undefined, { eligibleOnly: true })[25]?.id).toBe(first.id)
  } finally {
    db.close()
  }
})
