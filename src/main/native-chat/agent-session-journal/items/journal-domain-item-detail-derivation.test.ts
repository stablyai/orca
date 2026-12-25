import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { runJournalTransaction } from '../database/journal-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-migrations'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { readJournalDomainItemDetail } from './journal-domain-item-presentation'
import * as itemWire from './journal-domain-item-wire'
import { JOURNAL_COMPRESSED_WIRE_VERSION } from './journal-domain-item-wire'

const TARGET = { sessionId: 'chat-detail', epoch: 'epoch-1' }
const LARGE_PATCH = `@@ -1,4 +1,4 @@\n${Array.from(
  { length: 600 },
  (_, index) => `+added diff line ${index} with distinct context payload\n`
).join('')}`

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

describe('readJournalDomainItemDetail derivation counts', () => {
  it('skips detail derivation for wire_blob rows (0) and derives detail without wire compression for legacy rows (1)', () => {
    const db = new Database(':memory:')
    cleanups.push(() => db.close())
    migrateJournalDomainSchema(db)
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES(?,?,?,100,1)`
    ).run(TARGET.sessionId, 'workspace-1', TARGET.epoch)

    const diffItem: AgentJournalRenderItem = {
      itemId: 'diff-blob-row',
      revision: 1,
      sequence: 1,
      observedAt: 1_000,
      turnScope: { kind: 'thread' },
      body: {
        kind: 'diff',
        path: 'src/detail.ts',
        patch: {
          head: LARGE_PATCH,
          byteLength: Buffer.byteLength(LARGE_PATCH, 'utf8'),
          digest: 'digest-detail-blob',
          truncated: false
        }
      }
    }
    const legacyDiffItem: AgentJournalRenderItem = {
      ...diffItem,
      itemId: 'diff-legacy-row',
      sequence: 2
    }

    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, TARGET, {
        item: diffItem,
        ordinal: 1,
        hidden: false,
        ownerFence: 1
      })
      writeJournalDomainCurrentItem(db, TARGET, {
        item: legacyDiffItem,
        ordinal: 2,
        hidden: false,
        ownerFence: 1
      })
    })

    // Control: normal write persisted wire_version = -1 with compressed wire_blob.
    expect(
      db
        .prepare(
          `SELECT wire_version, wire_json IS NULL AS wire_json_null, wire_blob IS NOT NULL AS has_blob
          FROM journal_items WHERE item_id='diff-blob-row'`
        )
        .get()
    ).toEqual({
      wire_version: JOURNAL_COMPRESSED_WIRE_VERSION,
      wire_json_null: 1,
      has_blob: 1
    })

    // Turn diff-legacy-row into a legacy schema-1 row (wire_version=NULL, no wire_json/wire_blob).
    db.prepare(
      `UPDATE journal_items SET wire_version=NULL, wire_bytes=NULL, wire_json=NULL, wire_blob=NULL
      WHERE session_id=? AND epoch=? AND item_id='diff-legacy-row'`
    ).run(TARGET.sessionId, TARGET.epoch)

    const detailSpy = vi.spyOn(itemWire, 'journalDomainItemDetail')
    const wireSpy = vi.spyOn(itemWire, 'journalDomainItemWire')
    const compressSpy = vi.spyOn(itemWire, 'compressJournalWireJson')
    cleanups.push(() => {
      detailSpy.mockRestore()
      wireSpy.mockRestore()
      compressSpy.mockRestore()
    })

    // wire_blob row: 0 detail derivations, 0 wire derivations, 0 compressions.
    const blobDetail = readJournalDomainItemDetail(db, TARGET, 'diff-blob-row')
    expect(blobDetail?.body.kind === 'diff' && blobDetail.body.patch.head).toBe(LARGE_PATCH)
    expect(detailSpy).toHaveBeenCalledTimes(0)
    expect(wireSpy).toHaveBeenCalledTimes(0)
    expect(compressSpy).toHaveBeenCalledTimes(0)

    // Legacy wire_version=NULL row: 1 detail derivation, 0 wire derivations, 0 compressions.
    const legacyDetail = readJournalDomainItemDetail(db, TARGET, 'diff-legacy-row')
    expect(legacyDetail?.body.kind === 'diff' && legacyDetail.body.patch.head).toBe(LARGE_PATCH)
    expect(detailSpy).toHaveBeenCalledTimes(1)
    expect(wireSpy).toHaveBeenCalledTimes(0)
    expect(compressSpy).toHaveBeenCalledTimes(0)
  })
})
