import { describe, expect, it } from 'vitest'
import type { OrchestrationDb } from '../orchestration-db'
import { listUnreadBotGroupRoomMail, type UnreadBotGroupRoomMailRow } from './bot-group-messages-db'

describe('listUnreadBotGroupRoomMail', () => {
  it('does not copy SQLite rows for N or 10N unread mail', () => {
    for (const count of [1_000, 10_000]) {
      const rows: UnreadBotGroupRoomMailRow[] = Array.from({ length: count }, (_, index) => ({
        id: `mail-${index}`,
        thread_id: null
      }))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the method's database seam is exercised.
      const db = {
        db: { prepare: () => ({ all: () => rows }) }
      } as unknown as OrchestrationDb

      expect(listUnreadBotGroupRoomMail.call(db, 'room:1')).toBe(rows)
    }
  })
})
