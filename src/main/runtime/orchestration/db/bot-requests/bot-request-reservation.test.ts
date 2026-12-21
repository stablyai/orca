// A restart releases an unfinished reservation; delivered mail still dedupes the same send.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

const reservation = (messageId: string) => ({
  messageId,
  rootKey: 'root',
  sendKey: 'send',
  fromBotId: null,
  toBotId: 'bot',
  purpose: 'question' as const,
  depth: 1,
  record: '{}'
})
const mail = (id: string) => ({ id, from: 'owner', to: 'bot', subject: 'Look' })
const blocked = (db: OrchestrationDb) =>
  db.botRequestBlocked({ sendKey: 'send', purpose: 'question' })

it('releases an orphan on reopen but keeps a live reservation until release', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-bot-request-'))
  const path = join(directory, 'orchestration.db')
  let db = new OrchestrationDb(path)
  try {
    db.reserveBotRequest(reservation('reserved'))
    expect(blocked(db)).toEqual({ kind: 'duplicate', messageId: 'reserved' })
    db.close()

    db = new OrchestrationDb(path)
    expect(blocked(db)).toBeNull()
    // Peer mail retries with the same id, so this reservation must reuse the orphaned row.
    db.reserveBotRequest(reservation('reserved'))
    expect(() =>
      db.admitReservedBotRequest(mail('reserved'), () => {
        throw new Error('rollback')
      })
    ).toThrow('rollback')
    expect(db.getMessageById('reserved')).toBeUndefined()
    expect(blocked(db)).toEqual({ kind: 'duplicate', messageId: 'reserved' })
    db.releaseBotRequest('reserved')
    expect(blocked(db)).toBeNull()

    db.reserveBotRequest(reservation('reserved'))
    db.admitReservedBotRequest(mail('reserved'))
    db.close()

    db = new OrchestrationDb(path)
    expect(blocked(db)).toEqual({ kind: 'duplicate', messageId: 'reserved' })
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
