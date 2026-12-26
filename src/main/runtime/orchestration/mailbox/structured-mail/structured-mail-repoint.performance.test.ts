// PR #52760: a restart that finds many pointers in doubt must not sweep the runtime's re-pointer
// memory with one query per entry on every add (80,674 queries for 1,100, 59,970,724 for 11,000).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import { StructuredMailAuthority } from './structured-mail-custody'

const MAILBOX = 'orca_session_id:00000000-0000-4000-8000-000000000001'

describe('in-doubt pointer memory performance contract', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  it.each([
    [1_100, 3],
    [11_000, 34]
  ])(
    '%i unread messages in doubt cost %i unread reads, and each gets one pointer',
    (count, reads) => {
      const db = new OrchestrationDb(':memory:')
      dbs.push(db)
      const ids = Array.from(
        { length: count },
        (_, at) =>
          db.messages.insertMessage({
            from: 'orca_session_id:peer',
            to: MAILBOX,
            subject: `m${at}`
          }).id
      )
      const authority = new StructuredMailAuthority({ getDb: () => db, resolve: () => null })
      const prepare = vi.spyOn(db.db, 'prepare')
      const row = (id: string) => ({
        mailbox_handle: MAILBOX,
        message_id: id,
        session_id: 'session',
        operation_id: 'op',
        minted_at_ms: 0
      })
      expect(ids.every((id) => authority.repointOnce(row(id)))).toBe(true)
      expect(ids.some((id) => authority.repointOnce(row(id)))).toBe(false)
      const sweeps = prepare.mock.calls.filter(([sql]) =>
        String(sql).includes('WHERE read = 0 AND id IN')
      )
      expect(sweeps).toHaveLength(reads)
    }
  )
})
