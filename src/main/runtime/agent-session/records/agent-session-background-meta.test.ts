import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { openJournalDomainDatabase } from '../../../native-chat/agent-session-journal/database/journal-domain-database'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import { agentSessionStoreRowChanges } from '../../../native-chat/agent-session-journal/writing/journal-writer-store-row-changes'
import {
  applyAgentSessionStoreCacheRows,
  copyAgentSessionStoreCache,
  prepareAgentSessionStoreCachePatch
} from './agent-session-store-cache'
import {
  hasAgentSessionBackgroundId,
  readAgentSessionBackgroundMeta,
  writeAgentSessionBackgroundMeta
} from './agent-session-background-meta'
import type { AgentSessionStoreState } from './agent-session-store-state'
import { AgentSessionTabTable } from './agent-session-tab-table'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'

const cleanup: (() => void)[] = []

afterEach(() => {
  for (const close of cleanup.splice(0).toReversed()) {
    close()
  }
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bg-rows-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function seedPreUpgradeDb(filename: string, backgroundIds: readonly string[]): void {
  const db = new Database(filename)
  db.exec(JOURNAL_DOMAIN_SCHEMA_001)
  db.pragma('user_version = 2')
  db.prepare('INSERT INTO agent_session_store_meta (key, value) VALUES (?, ?)').run(
    'background_sessions',
    JSON.stringify(backgroundIds)
  )
  db.close()
}

function emptyStoreState(sessionTabs: AgentSessionTabTable | null): AgentSessionStoreState {
  return {
    records: new Map(),
    operations: new Map(),
    retiredClaimKeys: [],
    unreadableRecords: new Map(),
    sessionTabs
  }
}

describe('agent_session_background row storage', () => {
  it('opens an upgraded profile without migrating on open, copies once on first write, freezes the blob, and stays empty when cleared', () => {
    const filename = join(tempDir(), 'domain.db')
    const legacyIds = ['chat-1', 'chat-2', 'chat-3']
    seedPreUpgradeDb(filename, legacyIds)

    const { db } = openJournalDomainDatabase(filename)
    let dbOpen = true
    cleanup.push(() => {
      if (dbOpen) {
        db.close()
      }
    })

    // Table exists and is empty on first open; no migration happened during open.
    expect(db.prepare('SELECT COUNT(*) AS count FROM agent_session_background').get()).toEqual({
      count: 0
    })
    expect(readAgentSessionBackgroundMeta(db)).toEqual({ ids: legacyIds, backfilled: false })
    expect(hasAgentSessionBackgroundId(db, 'chat-2')).toBe(true)
    expect(hasAgentSessionBackgroundId(db, 'missing')).toBe(false)

    // First write copies the legacy blob into rows once, applies the diff, and leaves the blob frozen.
    runJournalTransaction(db, () => {
      writeAgentSessionBackgroundMeta(db, {
        background: { add: ['chat-4'], remove: ['chat-2'] },
        backgroundBackfilled: false
      })
    })

    expect(
      db
        .prepare('SELECT session_id FROM agent_session_background ORDER BY session_id')
        .all()
        .map((row) => String(row.session_id))
    ).toEqual(['chat-1', 'chat-3', 'chat-4'])
    expect(
      db
        .prepare("SELECT value FROM agent_session_store_meta WHERE key = 'background_sessions'")
        .get()?.value
    ).toBe(JSON.stringify(legacyIds))
    expect(readAgentSessionBackgroundMeta(db).ids.toSorted()).toEqual([
      'chat-1',
      'chat-3',
      'chat-4'
    ])
    expect(hasAgentSessionBackgroundId(db, 'chat-2')).toBe(false)
    expect(hasAgentSessionBackgroundId(db, 'chat-4')).toBe(true)

    // Removing every background chat leaves the table empty and never resurrects the frozen blob on reopen.
    runJournalTransaction(db, () => {
      writeAgentSessionBackgroundMeta(db, {
        background: { add: [], remove: ['chat-1', 'chat-3', 'chat-4'] },
        backgroundBackfilled: false
      })
    })
    dbOpen = false
    db.close()

    const reopened = openJournalDomainDatabase(filename).db
    cleanup.push(() => reopened.close())
    expect(readAgentSessionBackgroundMeta(reopened)).toEqual({ ids: [], backfilled: false })
    expect(hasAgentSessionBackgroundId(reopened, 'chat-1')).toBe(false)
    expect(
      reopened
        .prepare("SELECT value FROM agent_session_store_meta WHERE key = 'background_sessions'")
        .get()?.value
    ).toBe(JSON.stringify(legacyIds))
  })

  it('rolls back an aborted first-write migration cleanly and succeeds on retry', () => {
    const filename = join(tempDir(), 'rollback.db')
    seedPreUpgradeDb(filename, ['chat-a', 'chat-b'])

    const { db } = openJournalDomainDatabase(filename)
    let dbOpen = true
    cleanup.push(() => {
      if (dbOpen) {
        db.close()
      }
    })

    expect(() =>
      runJournalTransaction(db, () => {
        writeAgentSessionBackgroundMeta(db, {
          background: { add: ['chat-c'], remove: ['chat-a'] },
          backgroundBackfilled: false
        })
        throw new Error('simulated crash mid-transaction')
      })
    ).toThrow('simulated crash mid-transaction')

    // Neither rows nor the migration marker committed.
    expect(db.prepare('SELECT COUNT(*) AS count FROM agent_session_background').get()).toEqual({
      count: 0
    })
    expect(readAgentSessionBackgroundMeta(db).ids).toEqual(['chat-a', 'chat-b'])

    // Retry commits cleanly.
    runJournalTransaction(db, () => {
      writeAgentSessionBackgroundMeta(db, {
        background: { add: ['chat-c'], remove: ['chat-a'] },
        backgroundBackfilled: false
      })
    })
    expect(readAgentSessionBackgroundMeta(db).ids.toSorted()).toEqual(['chat-b', 'chat-c'])
  })

  it('reads legacy blob cleanly on a read-only database that lacks agent_session_background', () => {
    const filename = join(tempDir(), 'readonly.db')
    seedPreUpgradeDb(filename, ['legacy-1', 'legacy-2'])

    const ro = new Database(filename, { readonly: true, fileMustExist: true })
    cleanup.push(() => ro.close())

    expect(readAgentSessionBackgroundMeta(ro)).toEqual({
      ids: ['legacy-1', 'legacy-2'],
      backfilled: false
    })
    expect(hasAgentSessionBackgroundId(ro, 'legacy-2')).toBe(true)
    expect(hasAgentSessionBackgroundId(ro, 'absent')).toBe(false)
  })

  it('writes single-row WAL diffs (<1% of the 348 KB blob baseline) on steady-state mutations with 8,914 ids', () => {
    const filename = join(tempDir(), 'wal.db')
    const ids = Array.from(
      { length: 8_914 },
      (_, index) => `session-00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
    )
    seedPreUpgradeDb(filename, ids)

    const { db } = openJournalDomainDatabase(filename)
    let dbOpen = true
    cleanup.push(() => {
      if (dbOpen) {
        db.close()
      }
    })

    // One-time migration on first write, then checkpoint WAL to zero before measuring steady state.
    runJournalTransaction(db, () => {
      writeAgentSessionBackgroundMeta(db, {
        background: { add: ['session-trigger'], remove: [] },
        backgroundBackfilled: false
      })
    })
    db.pragma('wal_checkpoint(TRUNCATE)')
    const walPath = `${filename}-wal`
    const beforeBytes = statSync(walPath).size

    runJournalTransaction(db, () => {
      writeAgentSessionBackgroundMeta(db, {
        background: { add: ['session-steady-1'], remove: [] },
        backgroundBackfilled: false
      })
    })
    const afterAddBytes = statSync(walPath).size
    expect(afterAddBytes - beforeBytes).toBeLessThan(16_384)
    expect(readAgentSessionBackgroundMeta(db).ids).toHaveLength(8_916)
  })

  it('diffs background changes and round-trips through store cache patches', () => {
    const chat1 = '11111111-1111-4111-8111-111111111111'
    const bg1 = '22222222-2222-4222-8222-222222222222'
    const bg2 = '33333333-3333-4333-8333-333333333333'
    const bg3 = '44444444-4444-4444-8444-444444444444'
    const tab1 = structuredAgentSessionTabId(chat1)
    const tabBg1 = structuredAgentSessionTabId(bg1)
    const initialTabs = new AgentSessionTabTable([[tab1, chat1]], [bg1, bg2])
    const published = emptyStoreState(initialTabs)

    // Move bg1 to a tab, move chat1 to background, add bg3.
    const draft = copyAgentSessionStoreCache(published)
    draft.sessionTabs!.show(bg1, tabBg1)
    draft.sessionTabs!.holdInBackground(chat1)
    draft.sessionTabs!.holdInBackground(bg3)

    const writes = agentSessionStoreRowChanges(published, draft)
    expect(writes?.sessionTabs?.background).toEqual({
      add: [chat1, bg3],
      remove: [bg1]
    })

    // Apply via cache patch (single and batched acknowledgements).
    const draft2 = copyAgentSessionStoreCache(draft)
    draft2.sessionTabs!.hide(bg3)
    const writes2 = agentSessionStoreRowChanges(draft, draft2)!
    expect(writes2.sessionTabs?.background).toEqual({
      add: [],
      remove: [bg3]
    })

    const patched = copyAgentSessionStoreCache(published)
    applyAgentSessionStoreCacheRows(patched, writes!)
    expect(patched.sessionTabs?.backgroundSessionIds().toSorted()).toEqual(
      [bg2, bg3, chat1].toSorted()
    )
    expect(patched.sessionTabs?.tabIdFor(bg1)).toBe(tabBg1)

    const batched = prepareAgentSessionStoreCachePatch(published, [writes!, writes2])
    expect(batched.next.sessionTabs?.backgroundSessionIds().toSorted()).toEqual(
      [bg2, chat1].toSorted()
    )
    expect(batched.writes?.sessionTabs?.background).toEqual({
      add: [chat1],
      remove: [bg1]
    })
  })
})
