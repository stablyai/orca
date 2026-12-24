// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { applyJournalWriterEffect } from './journal-writer-effects'
import { applyJournalSqlMaintenance } from './journal-sql-maintenance'
import { readJournalSqlDatabase } from './journal-sql-database-read'
import { JournalSqlBackgroundMaintenance } from './journal-sql-background-maintenance'
import { JournalSqlActivity } from './journal-sql-activity'
import { JournalSqlDatabase } from './database/journal-sql-database'
import { journalDomainDatabasePath } from './database/journal-host-database'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from './journal-sql-worker-bundle.test-fixture'
import { encodeAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'

const IDLE_BEFORE = 10_000
const LOCATION = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'repo::/workspaces/repo/gone',
  workspaceKind: 'git-worktree'
} as const

const RELEASED_LEASE = agentSessionRecordFixture({ sessionId: 'gone-chat' }).lease

const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function inTransaction<T>(db: Database.Database, run: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** Two chats with tabs and history; `gone` has 70 items over two epochs, more than one page. */
function journal(gone: Partial<AgentSessionRecord> = {}) {
  const db = new Database(':memory:')
  databases.push(db)
  migrateJournalDomainSchema(db)
  const records = [
    {
      ...agentSessionRecordFixture({
        sessionId: 'gone-chat',
        createdAt: 5_000,
        location: LOCATION
      }),
      // Every launch's lease reconciliation stamps both; the user did nothing.
      updatedAt: 20_000,
      lease: { ...RELEASED_LEASE, lastRenewedAt: 20_000 },
      ...gone
    },
    agentSessionRecordFixture({ sessionId: 'kept-chat', createdAt: 5_000, location: LOCATION })
  ]
  records.forEach((record, position) => {
    db.prepare('INSERT INTO agent_session_records(session_id,record_json) VALUES(?,?)').run(
      record.sessionId,
      JSON.stringify(encodeAgentSessionRecord(record))
    )
    db.prepare('INSERT INTO agent_session_tabs VALUES(?,?,?)').run(
      `tab-${record.sessionId}`,
      record.sessionId,
      position
    )
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_activity_at)
      VALUES(?,?,'current',5000)`).run(record.sessionId, LOCATION.workspaceId)
  })
  db.prepare("INSERT INTO agent_session_store_meta VALUES('session_tabs_recorded','1')").run()
  db.prepare(
    "INSERT INTO agent_session_store_meta VALUES('journal.legacy-revision:gone-chat','[\"legacy\",3]')"
  ).run()
  const item = db.prepare(`INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,
    sequence,sequence_index,owner_fence,payload_json) VALUES(?,?,?,?,1,?,0,1,'{"text":"saved"}')`)
  for (let index = 0; index < 70; index++) {
    item.run('gone-chat', index < 35 ? 'retired' : 'current', `item-${index}`, index, index)
  }
  item.run('kept-chat', 'current', 'item-0', 0, 0)
  db.prepare(`INSERT INTO journal_events VALUES('gone-chat','current',1,100,'{}')`).run()
  db.prepare(`INSERT INTO journal_provider_activity VALUES('gone-chat','current',1,5000)`).run()
  return db
}

function forget(
  db: Database.Database,
  location: AgentSessionRecord['location'] = LOCATION,
  tabless = false
) {
  const result = inTransaction(db, () =>
    applyJournalWriterEffect(db, '/state', {
      kind: 'store',
      mutation: {
        input: {
          kind: 'command',
          command: {
            kind: 'forget-idle',
            sessionId: 'gone-chat',
            location,
            idleBefore: IDLE_BEFORE,
            legacyTabIds: [],
            tabless
          }
        }
      }
    })
  )
  return typeof result === 'object' && result !== null && 'value' in result ? result.value : null
}

const count = (db: Database.Database, sql: string): number =>
  Number(db.prepare(`SELECT COUNT(*) AS count FROM ${sql}`).get()?.count)

it('deletes an idle chat with its tab, then every journal row in background pages, keeping its legacy revision', async () => {
  const db = journal()
  expect(forget(db)).toBe(true)
  expect(count(db, "agent_session_records WHERE session_id='gone-chat'")).toBe(0)
  expect(count(db, "agent_session_tabs WHERE session_id='gone-chat'")).toBe(0)

  const maintenance = new JournalSqlBackgroundMaintenance(
    {
      maintain: async (operation) =>
        inTransaction(db, () => applyJournalSqlMaintenance(db, operation))
    },
    { database: async (operation) => readJournalSqlDatabase(db, operation) },
    {
      rememberListedHead: () => false,
      ensure: async () => null,
      compareLegacyChats: async () => {},
      deferred: () => false,
      resumed: () => false,
      passCompleted: () => {},
      deferPass: () => {}
    },
    new JournalSqlActivity(),
    (error) => {
      throw error
    }
  )
  await maintenance.requestSweep()
  maintenance.stop()

  expect(count(db, "journal_items WHERE session_id='gone-chat'")).toBe(0)
  expect(count(db, "journal_events WHERE session_id='gone-chat'")).toBe(0)
  expect(count(db, "journal_provider_activity WHERE session_id='gone-chat'")).toBe(0)
  expect(count(db, "journal_chat_state WHERE session_id='gone-chat'")).toBe(0)
  expect(count(db, "agent_session_store_meta WHERE key LIKE 'journal.forgotten-chat:%'")).toBe(0)
  expect(
    db
      .prepare(
        "SELECT value FROM agent_session_store_meta WHERE key='journal.legacy-revision:gone-chat'"
      )
      .get()?.value
  ).toBe('["legacy",3]')
  expect(count(db, "agent_session_records WHERE session_id='kept-chat'")).toBe(1)
  expect(count(db, "agent_session_tabs WHERE session_id='kept-chat'")).toBe(1)
  expect(count(db, "journal_items WHERE session_id='kept-chat'")).toBe(1)
  expect(count(db, "journal_chat_state WHERE session_id='kept-chat'")).toBe(1)
})

it('deletes a tabless chat without loading the tab index, and never takes a tab main missed', () => {
  const db = journal()
  db.prepare("DELETE FROM agent_session_tabs WHERE session_id='gone-chat'").run()
  const prepare = db.prepare.bind(db)
  let indexLoads = 0
  const tabReads: string[] = []
  db.prepare = (sql: string) => {
    indexLoads += sql.includes('FROM agent_session_tabs ORDER BY position') ? 1 : 0
    if (sql.includes('FROM agent_session_tabs WHERE')) {
      tabReads.push(sql)
    }
    return prepare(sql)
  }
  expect(forget(db, LOCATION, true)).toBe(true)
  expect(indexLoads).toBe(0)
  // Its one lookup searches by chat; scanning every tab per deleted chat is what this avoids.
  expect(tabReads.length).toBeGreaterThan(0)
  for (const sql of tabReads) {
    const plan = prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all('gone-chat')
      .map((step) => String(step.detail))
    expect(plan.join(' ')).toMatch(
      /SEARCH agent_session_tabs USING .*INDEX agent_session_tabs_session/
    )
  }
  expect(count(db, "agent_session_records WHERE session_id='gone-chat'")).toBe(0)
  expect(db.prepare('SELECT tab_id, session_id, position FROM agent_session_tabs').all()).toEqual([
    { tab_id: 'tab-kept-chat', session_id: 'kept-chat', position: 1 }
  ])

  // Main's word is checked: a tab it didn't know about still goes with its chat.
  const stale = journal()
  expect(forget(stale, LOCATION, true)).toBe(true)
  expect(count(stale, "agent_session_tabs WHERE session_id='gone-chat'")).toBe(0)
  expect(count(stale, "agent_session_tabs WHERE session_id='kept-chat'")).toBe(1)
})

it('takes the revision a chat awaiting its older-Orca compare waited on, so no copy brings it back', () => {
  const db = journal()
  db.prepare(
    `DELETE FROM agent_session_store_meta WHERE key='journal.legacy-revision:gone-chat'`
  ).run()
  db.prepare(
    `INSERT INTO agent_session_store_meta VALUES('journal.legacy-compare:gone-chat','["legacy",4]')`
  ).run()
  expect(forget(db)).toBe(true)
  expect(count(db, "agent_session_store_meta WHERE key LIKE 'journal.legacy-compare:%'")).toBe(0)
  expect(
    db
      .prepare(
        "SELECT value FROM agent_session_store_meta WHERE key='journal.legacy-revision:gone-chat'"
      )
      .get()?.value
  ).toBe('["legacy",4]')
})

it("drops a forgotten copy's mapping and failure, so none of its keys outlive it", () => {
  const db = journal()
  for (const [key, value] of [
    ['journal.legacy-copy-source:gone-chat', 'original-chat'],
    ['journal.legacy-failed:gone-chat', '{"revision":null,"error":"damaged"}'],
    ['journal.legacy-pending-copy:original-chat', 'gone-chat']
  ]) {
    db.prepare('INSERT INTO agent_session_store_meta VALUES(?,?)').run(key, value)
  }
  expect(forget(db)).toBe(true)
  expect(
    count(
      db,
      "agent_session_store_meta WHERE key LIKE 'journal.legacy-copy-source:%' OR key LIKE 'journal.legacy-failed:%' OR key LIKE 'journal.legacy-pending-copy:%'"
    )
  ).toBe(0)
})

const refusals: {
  name: string
  gone?: Partial<AgentSessionRecord>
  arrange?: (db: Database.Database) => void
  location?: AgentSessionRecord['location']
}[] = [
  {
    name: 'an owner reserved it',
    gone: { lease: { ...RELEASED_LEASE, claimStatus: 'reserved', reservedSpawnToken: 'spawn' } }
  },
  {
    name: 'Orca has not reconciled it since launch',
    gone: { lease: { ...RELEASED_LEASE, unreconciled: true } }
  },
  { name: 'it was created since the cutoff', gone: { createdAt: 20_000 } },
  { name: 'a turn ended since the cutoff', gone: { lastTurn: { state: 'settled', at: 20_000 } } },
  {
    name: 'the user sent since the cutoff',
    arrange: (db) =>
      db
        .prepare(`INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,
        attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,payload_json)
        VALUES('gone-chat','current','sent',1,0,1,'item-69',69,20000,'fingerprint','accepted','body')`)
        .run()
  },
  {
    name: 'its /clear continuation is still saved',
    gone: {
      conversationCommand: {
        command: 'clear',
        state: 'completed',
        replacementSessionId: 'kept-chat',
        operationId: 'clear-operation',
        callerKey: 'caller',
        phase: 'committed'
      }
    }
  },
  { name: 'its last turn is still open', gone: { lastTurn: { state: 'open', at: 5_000 } } },
  {
    name: 'the agent ran since the cutoff',
    arrange: (db) =>
      db
        .prepare(`INSERT INTO journal_provider_activity VALUES('gone-chat','current',2,20000)`)
        .run()
  },
  {
    name: 'input waits to be sent',
    arrange: (db) =>
      db
        .prepare(`INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,
        attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,payload_json)
        VALUES('gone-chat','current','send',1,0,1,'item-69',69,1,'fingerprint','pending','body')`)
        .run()
  },
  {
    name: 'queued text waits to be sent',
    arrange: (db) =>
      db
        .prepare(
          `INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,state,position,command_turn_item_id,payload_json) VALUES('gone-chat','current','queued',1,'waiting',1,NULL,'body')`
        )
        .run()
  },
  {
    name: 'it is recorded somewhere other than where the sweep saw it',
    location: { ...LOCATION, workspaceId: 'repo::/workspaces/repo/live' }
  }
]

it.each(refusals)('keeps a chat when $name', ({ gone, arrange, location }) => {
  const db = journal(gone)
  arrange?.(db)
  expect(forget(db, location)).toBe(false)
  expect(count(db, "agent_session_records WHERE session_id='gone-chat'")).toBe(1)
  expect(count(db, "agent_session_tabs WHERE session_id='gone-chat'")).toBe(1)
  expect(count(db, "agent_session_store_meta WHERE key LIKE 'journal.forgotten-chat:%'")).toBe(0)
})

it('backs off failed sweeps across ordinary writes, then removes rows on the next minute after forgetChat commits', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(10_000_000)
  const root = await mkdtemp(join(tmpdir(), 'orca-forgotten-backoff-'))
  let readerFails = true
  let sweepAttempts = 0
  let database: JournalSqlDatabase | undefined
  try {
    // Seed a real on-disk journal DB with one idle chat and history rows.
    const seedDb = new Database(journalDomainDatabasePath(root))
    migrateJournalDomainSchema(seedDb)
    const goneRecord = {
      ...agentSessionRecordFixture({
        sessionId: 'gone-chat',
        createdAt: 5_000,
        location: LOCATION
      }),
      updatedAt: 20_000,
      lease: { ...RELEASED_LEASE, lastRenewedAt: 20_000 }
    }
    seedDb
      .prepare('INSERT INTO agent_session_records(session_id,record_json) VALUES(?,?)')
      .run('gone-chat', JSON.stringify(encodeAgentSessionRecord(goneRecord)))
    seedDb
      .prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_activity_at)
         VALUES('gone-chat',?,'current',5000)`
      )
      .run(LOCATION.workspaceId)
    seedDb
      .prepare(
        `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,
         sequence,sequence_index,owner_fence,payload_json) VALUES('gone-chat','current','item-0',0,1,0,0,1,'{"text":"saved"}')`
      )
      .run()
    seedDb.close()

    database = await JournalSqlDatabase.open(root, {
      writerPath: journalSqlWorkerPath(),
      readerPath: journalSqlReaderPath(),
      onMaintenanceError: () => {}
    })

    let discardDone = false
    let retiredDone = 0
    const realRead = database.readers.database.bind(database.readers)
    vi.spyOn(database.readers, 'database').mockImplementation(async (operation, options) => {
      if (operation.kind === 'retired-heads') {
        const result = await realRead(operation, options)
        if (result.kind === 'retired-heads' && result.heads.length === 0) {
          retiredDone += 1
        }
        return result
      }
      if (operation.kind === 'forgotten-chats') {
        if (operation.after === null) {
          sweepAttempts += 1
        }
        if (readerFails) {
          throw new Error('journal SQL reader exited (1)')
        }
        const result = await realRead(operation, options)
        if (result.kind === 'forgotten-chats' && result.sessionIds.length === 0) {
          discardDone = true
        }
        return result
      }
      return realRead(operation, options)
    })

    const ordinaryWrite = async (n: number): Promise<void> => {
      await database!.openSession(
        {
          sessionId: `kept-${n}`,
          workspaceId: LOCATION.workspaceId,
          hostId: 'local',
          agent: 'claude',
          providerHandle: null
        },
        5_000 + n
      )
    }

    const advanceMinute = async (): Promise<void> => {
      const before = retiredDone
      vi.advanceTimersByTime(60_000)
      await vi.waitFor(() => expect(retiredDone).toBeGreaterThan(before), { timeout: 10_000 })
      for (let i = 0; i < 8; i += 1) {
        await new Promise((resolve) => setImmediate(resolve))
      }
    }

    // Initial startup sweep fails (#1 -> wait 1 min).
    await database.startMaintenance()
    expect(sweepAttempts).toBe(1)

    // Minute 1: retries (#2 -> wait 2 min).
    await ordinaryWrite(1)
    await advanceMinute()
    await vi.waitFor(() => expect(sweepAttempts).toBe(2), { timeout: 10_000 })

    // Minute 2: skipped during 2-min wait even with an ordinary write.
    await ordinaryWrite(2)
    await advanceMinute()
    expect(sweepAttempts).toBe(2)

    // Minute 3: retries (#3 -> wait 4 min, next retry would be minute 7).
    await ordinaryWrite(3)
    await advanceMinute()
    await vi.waitFor(() => expect(sweepAttempts).toBe(3), { timeout: 10_000 })

    // Minute 4: skipped during 4-min wait even with an ordinary write.
    await ordinaryWrite(4)
    await advanceMinute()
    expect(sweepAttempts).toBe(3)

    // Reader recovers and forgetChat commits a real deletion while inside the 4-min wait.
    readerFails = false
    const forgotten = await database.forgetChat('gone-chat', async () => {
      const [result] = await database!.effects([
        {
          kind: 'store',
          mutation: {
            input: {
              kind: 'command',
              command: {
                kind: 'forget-idle',
                sessionId: 'gone-chat',
                location: LOCATION,
                idleBefore: IDLE_BEFORE,
                legacyTabIds: [],
                tabless: true
              }
            }
          }
        }
      ])
      return typeof result === 'object' && result !== null && 'value' in result
        ? result.value === true
        : false
    })
    expect(forgotten).toBe(true)

    // Minute 5 (only 1 min later, 2 min before backoff expiry): noteDeletion lets the next tick sweep.
    await advanceMinute()
    await vi.waitFor(() => expect(discardDone).toBe(true), { timeout: 10_000 })
    expect(sweepAttempts).toBe(4)
    await database.close()
    database = undefined

    const verifyDb = new Database(journalDomainDatabasePath(root), { readonly: true })
    databases.push(verifyDb)
    expect(count(verifyDb, "journal_items WHERE session_id='gone-chat'")).toBe(0)
    expect(count(verifyDb, "journal_chat_state WHERE session_id='gone-chat'")).toBe(0)
    expect(
      count(verifyDb, "agent_session_store_meta WHERE key LIKE 'journal.forgotten-chat:%'")
    ).toBe(0)
  } finally {
    vi.useRealTimers()
    if (database && !database.isClosed) {
      await database.close()
    }
    await rm(root, { recursive: true, force: true })
  }
})

it('removes a chat deleted during a failing mid-minute sweep on the next tick, while retired pages keep trying every minute', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(10_000_000)
  const db = journal()
  let failForgotten = false
  let failRetired = false
  let retiredTries = 0
  let forgottenTries = 0
  let onForgottenRead = () => {}
  let gen = 0

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 16; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  const maintenance = new JournalSqlBackgroundMaintenance(
    {
      get mutationGeneration() {
        return gen
      },
      maintain: async (operation) => {
        if (operation.kind === 'compaction-state') {
          return { kind: 'compaction-state', completedAt: Date.now() }
        }
        return inTransaction(db, () => applyJournalSqlMaintenance(db, operation))
      }
    },
    {
      database: async (operation) => {
        if (operation.kind === 'retired-heads') {
          retiredTries += 1
          if (failRetired) {
            throw new Error('retired reader exited')
          }
          return { kind: 'retired-heads', heads: [], through: null }
        }
        if (operation.kind === 'forgotten-chats') {
          if (operation.after === null) {
            forgottenTries += 1
            onForgottenRead()
          }
          if (failForgotten) {
            throw new Error('forgotten reader exited')
          }
        }
        return readJournalSqlDatabase(db, operation)
      }
    },
    {
      rememberListedHead: () => false,
      ensure: async () => null,
      compareLegacyChats: async () => {},
      deferred: () => false,
      resumed: () => false,
      passCompleted: () => {},
      deferPass: () => {}
    },
    new JournalSqlActivity(),
    () => {}
  )

  try {
    await maintenance.start()
    await flush()

    // Case A: a deletion commits while a mid-minute requested sweep fails; next periodic tick removes it.
    vi.advanceTimersByTime(30_000)
    failForgotten = true
    onForgottenRead = () => {
      onForgottenRead = () => {}
      expect(forget(db)).toBe(true)
      gen += 1
      maintenance.noteDeletion()
    }
    await maintenance.requestSweep()
    failForgotten = false
    vi.advanceTimersByTime(30_000)
    await flush()
    expect(count(db, "journal_items WHERE session_id='gone-chat'")).toBe(0)
    expect(count(db, "agent_session_store_meta WHERE key LIKE 'journal.forgotten-chat:%'")).toBe(0)

    // P3-1: retired pages keep retrying every minute while forgotten-chat failures back off.
    failRetired = true
    failForgotten = true
    const retiredBefore = retiredTries
    const forgottenBefore = forgottenTries
    for (let i = 0; i < 6; i += 1) {
      gen += 1
      vi.advanceTimersByTime(60_000)
      await flush()
    }
    expect(retiredTries - retiredBefore).toBe(6)
    expect(forgottenTries - forgottenBefore).toBeLessThan(6)
  } finally {
    maintenance.stop()
    vi.useRealTimers()
  }
})
