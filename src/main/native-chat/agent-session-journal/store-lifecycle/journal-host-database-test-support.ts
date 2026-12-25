import {
  openTestAgentSessionDatabase,
  closeTestAgentSessionDatabase,
  closeTestAgentSessionRecordStores
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { journalRowSchemaVersion } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionJournalProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { JournalHostDatabase } from '../database/journal-host-database'

import '../durable-rows/journal-row-schema'
import { serializeJournalRow } from '../durable-rows/journal-row-encoding'
import type { JournalRow } from '../durable-rows/journal-row-schema'
import {
  publishJournalSessionEpoch,
  readJournalSessionEpoch
} from '../durable-rows/journal-row-table'
import type { AgentSessionJournal } from '../store/journal-store'
import type { AgentSessionJournalOptions } from '../journal-store-contracts'
// Share one connection per test profile to match production host ownership.

import type Database from '../../../sqlite/sync-database'

const opened = new Map<string, JournalHostDatabase>()

export function openTestJournalHostDatabase(stateDirectory: string): JournalHostDatabase {
  const directory = resolve(stateDirectory)
  const existing = opened.get(directory)
  if (existing && !existing.isClosed) {
    return existing
  }
  const database = JournalHostDatabase.open(directory)
  opened.set(directory, database)
  return database
}

export async function closeTestJournalHostDatabase(stateDirectory: string): Promise<void> {
  const directory = resolve(stateDirectory)
  await closeTestAgentSessionDatabase(directory)
  await opened.get(directory)?.close()
  opened.delete(directory)
}

export async function closeTestJournalHostDatabases(): Promise<void> {
  await closeTestAgentSessionRecordStores()
  for (const database of opened.values()) {
    await database.close()
  }
  opened.clear()
}

type TestJournalOptions = Omit<AgentSessionJournalOptions, 'database'> & {
  stateDirectory: string
}

type TrackedJournalOpener = {
  open: (options: TestJournalOptions) => Promise<AgentSessionJournal>
  track: <T extends AgentSessionJournal>(journal: T) => T
  closeAll: () => Promise<void>
}

export function createTrackedJournalOpener(
  fixture: { legacyInputs?: boolean } = {}
): TrackedJournalOpener {
  const journals: AgentSessionJournal[] = []
  const directories = new Set<string>()
  return {
    open: async ({ stateDirectory, ...options }) => {
      directories.add(resolve(stateDirectory))
      if (fixture.legacyInputs) {
        seedLegacyTestJournal(openTestJournalHostDatabase(stateDirectory), options)
      }
      const { openAgentSessionJournal } = await import('../store/journal-store-factory')
      const journal = await openAgentSessionJournal({
        ...options,
        database: await openTestAgentSessionDatabase(stateDirectory)
      })
      journals.push(journal)
      return journal
    },
    track: (journal) => {
      journals.push(journal)
      return journal
    },
    closeAll: async () => {
      await Promise.allSettled(journals.splice(0).map((journal) => journal.close()))
      for (const directory of directories) {
        await closeTestJournalHostDatabase(directory)
      }
      directories.clear()
    }
  }
}

/** Input-parser fixtures explicitly found an epoch in the shipped input format. */
export function seedLegacyTestJournal(
  database: JournalHostDatabase,
  options: Omit<TestJournalOptions, 'stateDirectory'>
): void {
  if (
    database.readOnly ||
    readJournalSessionEpoch(database.db, options.identity.sessionId) !== null
  ) {
    return
  }
  const epoch = options.mintEpoch?.() ?? randomUUID()
  database.transaction((db) => {
    publishJournalSessionEpoch(db, options.identity, epoch)
    insertTestJournalRow(db, options.identity.sessionId, {
      kind: 'epoch',
      v: journalRowSchemaVersion([]),
      epoch,
      seq: 1,
      fence: 0,
      ts: options.now?.() ?? Date.now(),
      reason: 'session_created',
      providerHandle: agentSessionJournalProviderHandle(options.identity)
    })
  })
}

function liveEpoch(db: Database.Database, sessionId: string): string {
  const epoch = readJournalSessionEpoch(db, sessionId)
  if (epoch === null) {
    throw new Error(`no journal for ${sessionId}`)
  }
  return epoch
}

function insertTestJournalRow(db: Database.Database, sessionId: string, row: JournalRow): void {
  insertTestJournalRowJson(db, sessionId, row.seq, serializeJournalRow(row), row.ts)
}

function insertTestJournalRowJson(
  db: Database.Database,
  sessionId: string,
  seq: number,
  rowJson: string,
  ts = 1
): void {
  db.prepare(
    'INSERT INTO journal_rows (session_id, epoch, seq, ts, row_json) VALUES (?, ?, ?, ?, ?)'
  ).run(sessionId, liveEpoch(db, sessionId), seq, ts, rowJson)
}
