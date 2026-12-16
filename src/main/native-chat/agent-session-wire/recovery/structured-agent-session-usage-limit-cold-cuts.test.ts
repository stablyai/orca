import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../../agent-session-journal/journal-domain-schema'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../agent-session-journal/database/journal-domain-schema-001'
import { readJournalSqlDatabase } from '../../agent-session-journal/journal-sql-database-read'
import { JournalSqlScope } from '../../agent-session-journal/journal-sql-scope'
import { JournalSqlStatusContext } from '../../agent-session-journal/journal-sql-status-context'
import { readJournalSqlUsageLimitCut } from '../../agent-session-journal/journal-sql-status-cuts'
import {
  JournalDamageError,
  JournalUnreleasedSchemaError
} from '../../agent-session-journal/replay/journal-open-failure'
import { JournalOutcomeDecodeError } from '../../agent-session-journal/writing/journal-write-guards'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

const noopLogger: StructuredAgentSessionLogger = {
  warn: () => {},
  error: () => {}
}

const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

const RESET_AT = 1_800_000_000_000

function seedChats(db: Database.Database): void {
  const turnPayload = JSON.stringify({
    itemId: 'turn-1',
    sequence: 1,
    body: {
      kind: 'turn',
      turnId: 't-1',
      providerTurnId: 't-1',
      state: 'completed',
      outcome: 'failure',
      startedAt: RESET_AT - 60_000,
      completedAt: RESET_AT - 30_000
    }
  })
  const limitStatusPayload = JSON.stringify({
    itemId: 'status-ul',
    sequence: 2,
    turnItemId: 'turn-1',
    body: {
      kind: 'status',
      text: 'Usage limit reached',
      failure: {
        kind: 'usageLimitReached',
        usageLimit: { resetsAt: RESET_AT }
      }
    }
  })
  const cleanTurnPayload = JSON.stringify({
    itemId: 'turn-clean',
    sequence: 1,
    body: {
      kind: 'turn',
      turnId: 't-clean',
      providerTurnId: 't-clean',
      state: 'completed',
      outcome: 'success',
      startedAt: RESET_AT - 60_000,
      completedAt: RESET_AT - 30_000
    }
  })
  db.exec(`
    INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, retained_sequence, highest_fence)
    VALUES
      ('chat-clean', 'w1', 'ep-clean', 1, 0, 1),
      ('chat-limited', 'w1', 'ep-limited', 2, 0, 1),
      ('chat-pending', 'w1', NULL, 0, 0, 0);
    INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      hidden, root, kind, message_role, turn_id, turn_item_id, opener_item_id, turn_marker,
      payload_json, outline_source_json, placement_json
    ) VALUES
      ('chat-clean', 'ep-clean', 'turn-clean', 1, 1, 1, 0, 1, 0, 1, 'turn', NULL, 't-clean', 'turn-clean', NULL, 1,
        '${cleanTurnPayload}', NULL, '{}'),
      ('chat-limited', 'ep-limited', 'turn-1', 1, 1, 1, 0, 1, 0, 1, 'turn', NULL, 't-1', 'turn-1', NULL, 1,
        '${turnPayload}', NULL, '{}'),
      ('chat-limited', 'ep-limited', 'status-ul', 2, 1, 2, 0, 1, 0, 1, 'status', NULL, 't-1', 'turn-1', NULL, 0,
        '${limitStatusPayload}', NULL, '{}');
  `)
}

function openFreshDb(): Database.Database {
  const db = new Database(':memory:')
  databases.push(db)
  migrateJournalDomainSchema(db)
  seedChats(db)
  return db
}

function openUpgradedDbWithoutUsageLimitIndex(): Database.Database {
  const db = new Database(':memory:')
  databases.push(db)
  db.exec(JOURNAL_DOMAIN_SCHEMA_001)
  db.pragma('user_version = 2')
  seedChats(db)
  return db
}

function readCandidates(db: Database.Database, sessionIds: readonly string[]): string[] | null {
  const res = readJournalSqlDatabase(db, { kind: 'usage-limit-chats', sessionIds })
  if (res.kind !== 'usage-limit-chats') {
    throw new Error('unexpected result kind')
  }
  return res.sessionIds
}

function readCutFromDb(db: Database.Database, sessionId: string) {
  const row = db
    .prepare('SELECT epoch FROM journal_chat_state WHERE session_id=? AND epoch IS NOT NULL')
    .get(sessionId)
  if (typeof row?.epoch !== 'string') {
    return null
  }
  return readJournalSqlUsageLimitCut(
    new JournalSqlStatusContext(new JournalSqlScope(db, sessionId, row.epoch))
  )
}

it('skips point-reads for migrated chats without usage-limit rows while finding limited and unmigrated chats', async () => {
  const freshDb = openFreshDb()
  const upgradedDb = openUpgradedDbWithoutUsageLimitIndex()
  const all = ['chat-clean', 'chat-limited', 'chat-pending', 'chat-unmigrated']

  expect(readCandidates(upgradedDb, all)).toEqual(all.slice(1))
  expect(readCandidates(freshDb, all)).toEqual(['chat-limited', 'chat-pending', 'chat-unmigrated'])

  let unindexedQueries = 0
  const unindexedReads: string[] = []
  const unindexedCold = new UsageLimitColdCuts({
    sessions: new Map(),
    readLoadedCut: async () => null,
    readUsageLimitCandidates: async (ids) => {
      unindexedQueries += 1
      return readCandidates(upgradedDb, ids)
    },
    readSavedCut: async (id) => {
      unindexedReads.push(id)
      return readCutFromDb(upgradedDb, id)
    },
    logger: noopLogger,
    switchReset: (_id, cut) => cut
  })
  await unindexedCold.readUnread(all)
  await unindexedCold.readUnread(all)
  expect(unindexedQueries).toBe(1)
  expect(unindexedReads).toEqual(all.slice(1))
  expect(await unindexedCold.read('chat-limited')).toMatchObject({
    turnItemId: 'turn-1',
    resetsAt: RESET_AT
  })

  const pointReads: string[] = []
  let candidateQueries = 0
  const cold = new UsageLimitColdCuts({
    sessions: new Map(),
    readLoadedCut: async () => null,
    readUsageLimitCandidates: async (ids) => {
      candidateQueries += 1
      return readCandidates(freshDb, ids)
    },
    readSavedCut: async (id) => {
      pointReads.push(id)
      return readCutFromDb(freshDb, id)
    },
    logger: noopLogger,
    switchReset: (_id, cut) => cut
  })

  await cold.readUnread(all)
  // chat-clean was filtered out without a point read; chat-limited, chat-pending, chat-unmigrated were read.
  expect(candidateQueries).toBe(1)
  expect(pointReads).toEqual(['chat-limited', 'chat-pending', 'chat-unmigrated'])
  expect(await cold.read('chat-clean')).toBeNull()
  expect(await cold.read('chat-limited')).toMatchObject({
    turnItemId: 'turn-1',
    resetsAt: RESET_AT
  })

  // Second pass with the same visible chats performs zero candidate queries and zero point reads.
  await cold.readUnread(all)
  expect(candidateQueries).toBe(1)
  expect(pointReads).toHaveLength(3)
})

it('does not retry failed cold reads until hidden/shown or opened, falls back on candidate error, and drops stale results', async () => {
  const warnings: string[] = []
  const pointReads: string[] = []
  let failCandidate = false
  let failColdRead = true

  const cold = new UsageLimitColdCuts({
    sessions: new Map(),
    readLoadedCut: async () => null,
    readUsageLimitCandidates: async (ids) => {
      if (failCandidate) {
        throw new Error('candidate query boom')
      }
      return ids
    },
    readSavedCut: async (id) => {
      pointReads.push(id)
      if (failColdRead) {
        throw new JournalDamageError('corrupt journal')
      }
      return null
    },
    logger: { warn: (msg: string) => warnings.push(msg), error: () => {} },
    switchReset: (_id, cut) => cut
  })

  // Failed cold read is skipped on subsequent passes until retain or forget.
  await cold.readUnread(['chat-bad'])
  await cold.readUnread(['chat-bad'])
  expect(pointReads).toEqual(['chat-bad'])
  expect(warnings).toHaveLength(1)

  // Hiding and re-showing clears failures so it is read again.
  failColdRead = false
  cold.retain(new Set())
  await cold.readUnread(['chat-bad'])
  expect(pointReads).toEqual(['chat-bad', 'chat-bad'])

  // Candidate query failure logs once and falls back to per-chat reads for that pass.
  failCandidate = true
  await cold.readUnread(['chat-fallback-1'])
  await cold.readUnread(['chat-fallback-2'])
  expect(pointReads).toContain('chat-fallback-1')
  expect(pointReads).toContain('chat-fallback-2')
  expect(warnings.filter((m) => m.includes('filter unread chats'))).toHaveLength(1)

  // A chat opened (forget) while the candidate query is in flight is not cached as null by the stale result.
  failCandidate = false
  let resolveGate!: () => void
  const gate = new Promise<void>((resolve) => {
    resolveGate = resolve
  })
  const coldRace = new UsageLimitColdCuts({
    sessions: new Map(),
    readLoadedCut: async () => null,
    readUsageLimitCandidates: async () => {
      await gate
      return []
    },
    readSavedCut: async () => null,
    logger: noopLogger,
    switchReset: (_id, cut) => cut
  })
  const pending = coldRace.readUnread(['chat-race'])
  coldRace.forget('chat-race')
  resolveGate()
  await pending
  expect(coldRace.has('chat-race')).toBe(false)

  // Direct read(id, true) ignores forget of another chat, but returns null on forget(id) or clear().
  let resolveOther!: () => void
  const otherGate = new Promise<void>((resolve) => {
    resolveOther = resolve
  })
  const coldOther = new UsageLimitColdCuts({
    sessions: new Map(),
    readLoadedCut: async () => null,
    readSavedCut: async () => {
      await otherGate
      return { turnItemId: 't-keep', resetsAt: RESET_AT, chain: 0 }
    },
    logger: noopLogger,
    switchReset: (_id, cut) => cut
  })
  const otherPending = coldOther.read('chat-cancel', true)
  coldOther.forget('chat-unrelated')
  resolveOther()
  expect(await otherPending).toMatchObject({ turnItemId: 't-keep', resetsAt: RESET_AT })
  expect(coldOther.has('chat-cancel')).toBe(true)

  let resolveDirect!: () => void
  const directGate = new Promise<void>((resolve) => {
    resolveDirect = resolve
  })
  const coldDirect = new UsageLimitColdCuts({
    sessions: new Map(),
    readLoadedCut: async () => null,
    readSavedCut: async () => {
      await directGate
      return { turnItemId: 't-stale', resetsAt: RESET_AT, chain: 0 }
    },
    logger: noopLogger,
    switchReset: (_id, cut) => cut
  })
  const directPending = coldDirect.read('chat-direct', true)
  coldDirect.clear()
  resolveDirect()
  expect(await directPending).toBeNull()
  expect(coldDirect.has('chat-direct')).toBe(false)
})

it('retries cold cuts fairly, promotes once on reader success, and retains typed damage', async () => {
  let now = 0
  const damage = new Map<string, Error>([
    ['sqlite', Object.assign(new Error('storage'), { code: 'ERR_SQLITE_ERROR', errcode: 11 })],
    ['schema', new JournalUnreleasedSchemaError('schema')],
    ['decode', new JournalOutcomeDecodeError('decode')]
  ])
  const botCut = { turnItemId: 'turn', resetsAt: RESET_AT, chain: 0 }
  const cutRead = vi.fn(async (id: string) => {
    const error = damage.get(id)
    if (error) {
      throw error
    }
    if (id === 'bot') {
      if (now < 610_000) {
        throw new Error('corrupt journal')
      }
      return botCut
    }
    return null
  })
  const cold = new UsageLimitColdCuts({
    now: () => now,
    sessions: new Map(),
    readSavedCut: cutRead,
    readLoadedCut: async () => null,
    logger: noopLogger,
    switchReset: (_id, cut) => cut
  })
  const attempts = () => cutRead.mock.calls.flat()
  await cold.readUnread(['bot'])
  now = 1_000
  await cold.readUnread(['healthy'])
  expect(attempts()).toEqual(['bot', 'healthy'])
  await cold.readUnread(['bot', ...damage.keys()])
  expect(attempts()).toEqual(['bot', 'healthy', 'bot', 'sqlite', 'schema'])
  await cold.readUnread(['bot', ...damage.keys()])
  for (const due of [21_000, 61_000, 141_000, 301_000, 601_000, 901_000]) {
    now = due - 1
    const before = cutRead.mock.calls.length
    await cold.readUnread(['bot', ...damage.keys(), 'healthy'])
    expect(cutRead).toHaveBeenCalledTimes(before)
    now = due
    await cold.readUnread(['bot', ...damage.keys()])
    expect(cutRead).toHaveBeenCalledTimes(before + 1)
  }
  expect(await cold.read('bot')).toEqual(botCut)
  for (const id of damage.keys()) {
    expect(attempts().filter((read) => read === id)).toHaveLength(1)
  }
  expect(attempts().filter((read) => read === 'healthy')).toHaveLength(1)
})

it('visits 100 delayed cuts once across 100 successful loaded reads', async () => {
  const cold = new UsageLimitColdCuts({
    now: () => 0,
    sessions: new Map([['loaded', {}]]),
    logger: noopLogger,
    readLoadedCut: async () => null,
    switchReset: (_id, cut) => cut,
    readSavedCut: async () => {
      throw new Error('reader unavailable')
    }
  })
  for (let id = 0; id < 100; id++) {
    await cold.readForSweep(String(id), true)
  }
  const delayed = cold['delayed']
  using iterated = vi.spyOn(delayed, Symbol.iterator)
  using read = vi.spyOn(delayed, 'get')
  for (let count = 0; count < 100; count++) {
    await cold.readForSweep('loaded')
  }
  expect(iterated).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledTimes(100)
})

it('backs off a failed indexed filter and retries the remaining cohort without promoting it', async () => {
  let now = 0
  const ids = Array.from({ length: 1_000 }, (_, index) => `chat-${index}`)
  const classify = vi
    .fn(async (_batch: readonly string[]) => ids.slice(6, 7))
    .mockRejectedValueOnce(new Error('reader unavailable'))
  const read = vi.fn(async (_id: string) => null)
  const cold = new UsageLimitColdCuts({
    now: () => now,
    sessions: new Map(),
    readSavedCut: read,
    readUsageLimitCandidates: classify,
    readLoadedCut: async () => null,
    logger: noopLogger,
    switchReset: (_id, cut) => cut
  })
  for (const [at, points] of [
    [0, 3],
    [9_999, 6],
    [10_000, 7]
  ]) {
    now = at
    await cold.readUnread(ids)
    expect(read.mock.calls.flat()).toEqual(ids.slice(0, points))
    expect(classify.mock.calls).toEqual(at < 10_000 ? [[ids]] : [[ids], [ids.slice(6)]])
  }
  for (let tick = 0; tick < 360; tick++) {
    now += 10_000
    await cold.readUnread(ids)
  }
  expect(classify).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledTimes(7)
})

it('classifies positive candidates once across multi-pass draining instead of re-querying every pass', async () => {
  const ids = Array.from({ length: 10 }, (_, i) => `cand-${i}`)
  let candidateQueries = 0
  const pointReads: string[] = []
  const cold = new UsageLimitColdCuts({
    sessions: new Map(),
    readLoadedCut: async () => null,
    readUsageLimitCandidates: async (batch) => {
      candidateQueries += 1
      return batch
    },
    readSavedCut: async (id) => {
      pointReads.push(id)
      return null
    },
    logger: noopLogger,
    switchReset: (_id, cut) => cut
  })

  for (let pass = 0; pass < 4; pass += 1) {
    await cold.readUnread(ids)
  }
  expect(candidateQueries).toBe(1)
  expect(pointReads).toEqual(ids)

  // Settled pass makes zero queries and zero point reads.
  await cold.readUnread(ids)
  expect(candidateQueries).toBe(1)
  expect(pointReads).toHaveLength(10)
})

it('admits only current visible status overflow on upgraded journals', () => {
  const db = openUpgradedDbWithoutUsageLimitIndex()
  db.exec(`WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<66)
    INSERT INTO journal_items(session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
      owner_fence, hidden, root, kind, payload_json)
    SELECT 'chat-clean', CASE WHEN n=66 THEN 'old' ELSE 'ep-clean' END, 'status-'||n,
      n+1,1,n+1,0,1,n=65,1,'status','invalid JSON' FROM rows`)
  expect(readCandidates(db, ['chat-clean'])).toEqual([])
  db.exec("UPDATE journal_items SET hidden=0 WHERE item_id='status-65'")
  expect(readCandidates(db, ['chat-clean'])).toEqual(['chat-clean'])
})

it.each([false, true])(
  'drains recovered cuts while preserving attribution retries (full pass first: %s)',
  async (fullFirst) => {
    const ids = Array.from({ length: 7 }, (_, index) => `recovered-${index}`)
    const holdId = 'ordinary-hold'
    const readSavedCut = vi.fn(async (_id: string) => null)
    const list = vi.fn(() => [...ids, holdId])
    const passes: (string[] | undefined)[] = []
    let hold: ((id: string) => void) | undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cold sweep test supplies its store and switch port
    const deps = {
      host: {
        logger: noopLogger,
        store: {
          listVisibleSessionIds: list,
          listBackgroundSessionIds: () => [],
          isSessionTabVisible: () => true,
          isSessionInBackground: () => false,
          getRecord: () => null
        }
      },
      sessions: new Map(),
      now: () => 0,
      readSavedCut,
      readUsageLimitCandidates: async () => [],
      accountSwitch: {
        bind: ({ onHold }: { onHold: typeof hold }) => (hold = onHold),
        releaseSwitchedExcept: async () => {},
        retain: () => {},
        begin: (
          _moved: unknown,
          attribution: (id: string) => boolean,
          scope?: ReadonlySet<string>
        ) => {
          passes.push(scope && [...scope])
          return {
            apply: async () => {
              const id = scope?.values().next().value
              if (id) {
                attribution(id)
              }
              return false
            }
          }
        },
        clear: () => {}
      }
    } as unknown as UsageLimitSweepDeps
    const controller = new StructuredAgentSessionUsageLimitContinue(deps)
    try {
      ids.forEach(controller.recovered)
      if (fullFirst) {
        await controller.tick()
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(passes).toEqual([undefined])
        expect(readSavedCut).not.toHaveBeenCalled()
      } else {
        hold?.(holdId)
        await vi.waitFor(() => expect(passes).toHaveLength(6))
        const batches = [[holdId, ...ids.slice(0, 3)], ids.slice(3, 6), ids.slice(6)]
        expect(passes).toEqual(batches.flatMap((batch) => [batch, batch]))
        expect(readSavedCut.mock.calls.map(([id]) => id)).toEqual(ids)
        expect(list).not.toHaveBeenCalled()
      }
    } finally {
      controller.dispose()
    }
  }
)
