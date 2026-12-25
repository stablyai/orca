import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import {
  recordRolloutPayload,
  resetRolloutConfigForTests
} from '../../../updater/rollout/rollout-flags'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { applyJournalSqlMaintenance } from '../journal-sql-maintenance'
import { readJournalSqlDatabase } from '../chat-reads/journal-sql-database-read'
import { JournalSqlBackgroundMaintenance } from '../maintenance/journal-sql-background-maintenance'
import { JournalSqlActivity } from '../maintenance/journal-sql-activity'
import { setJournalStoredOutputWrites } from './journal-stored-output'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import {
  journalStoredOutputWritesForLaunch,
  watchJournalStoredOutputRollout
} from './journal-stored-output-rollout'

const target = { sessionId: 'chat', epoch: 'epoch' }
const OUTPUT = 'line of tool output\n'.repeat(2_000)
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  setJournalStoredOutputWrites(true)
  resetRolloutConfigForTests()
  vi.useRealTimers()
})

function chat(lastSequence: number) {
  const db = new Database(':memory:')
  cleanups.push(() => db.close())
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',?,1)`).run(lastSequence)
  return {
    db,
    write: (item: AgentJournalRenderItem) =>
      runJournalTransaction(db, () =>
        writeJournalDomainCurrentItem(db, target, { item, hidden: false, ownerFence: 1 })
      ),
    stored: (itemId: string) =>
      db
        .prepare(
          'SELECT octet_length(output_blob) IS NOT NULL AS stored FROM journal_items WHERE item_id=?'
        )
        .get(itemId)!.stored
  }
}

function tool(itemId: string, sequence: number): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: itemId,
      input: {},
      state: 'completed',
      output: { head: OUTPUT, byteLength: OUTPUT.length, digest: 'd', truncated: false }
    }
  }
}

it('stops compressed writes from the next row when an off block arrives mid-run', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'orca-stored-output-rollout-'))
  cleanups.push(() => rmSync(userData, { recursive: true, force: true }))
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '1.4.290',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const { db, write, stored } = chat(20)
  // The writer's side of the owner's watch: the control message the worker applies on receipt.
  const applied: boolean[] = []
  cleanups.push(
    watchJournalStoredOutputRollout(true, (enabled) => {
      applied.push(enabled)
      setJournalStoredOutputWrites(enabled)
    })
  )

  write(tool('before', 10))
  await recordRolloutPayload({
    rollout: { version: 1, flags: { 'journal-stored-output-writes': { state: 'off' } } }
  })
  write(tool('after', 11))

  expect(applied).toEqual([false])
  // A writer opened after the block arrived starts from it, not from the launch's saved file.
  expect(journalStoredOutputWritesForLaunch()).toBe(false)
  expect([stored('before'), stored('after')]).toEqual([1, 0])
  const row = db
    .prepare(`SELECT payload_json, output_blob FROM journal_items WHERE item_id='before'`)
    .get()!
  const kept = readJournalStoredItem(
    db,
    [target.sessionId, target.epoch],
    row.payload_json,
    row.output_blob
  )
  expect(kept.body.kind === 'tool-call' && kept.body.output?.head).toBe(OUTPUT)
})

it('resumes compressing saved outputs when writes turn back on mid-run', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { db, write, stored } = chat(20)
  setJournalStoredOutputWrites(false)
  write(tool('saved', 10))
  const inTransaction = <T>(run: () => T): T => {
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
  const maintenance = new JournalSqlBackgroundMaintenance(
    {
      maintain: async (operation) => inTransaction(() => applyJournalSqlMaintenance(db, operation))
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
  cleanups.push(() => maintenance.stop())
  await maintenance.start()
  const tick = async () => {
    await vi.advanceTimersByTimeAsync(60_000)
    await maintenance.settled()
  }
  // A tick with writes off ends the pass for the launch.
  await tick()
  expect(stored('saved')).toBe(0)

  setJournalStoredOutputWrites(true)
  maintenance.storedOutput.resume()
  await tick()
  expect(stored('saved')).toBe(1)
})

it('prepares oversized compressible inline tool rows off the writer via maintenance reader/writer handoff', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { db, stored } = chat(20)
  const huge = 'oversized tool output line\n'.repeat(30_000)
  const item: AgentJournalRenderItem = {
    itemId: 'oversized',
    revision: 1,
    sequence: 10,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: 'oversized',
      input: {},
      state: 'failed',
      output: {
        head: huge,
        byteLength: Buffer.byteLength(huge, 'utf8'),
        digest: 'dh',
        truncated: false
      }
    }
  }
  db.prepare(
    `INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      hidden, kind, lifecycle_state, wire_version, payload_json
    ) VALUES('chat', 'epoch', 'oversized', 1, 1, 10, 0, 1, 0, 'tool-call', 'failed', 1, ?)`
  ).run(JSON.stringify(item))

  let readerPrepared = 0
  const inTransaction = <T>(run: () => T): T => {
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
  const maintenance = new JournalSqlBackgroundMaintenance(
    {
      maintain: async (operation) => inTransaction(() => applyJournalSqlMaintenance(db, operation))
    },
    {
      database: async (operation) => {
        if (operation.kind === 'stored-output-prepare-oversized') {
          readerPrepared++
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
    (error) => {
      throw error
    }
  )
  cleanups.push(() => maintenance.stop())
  await maintenance.start()
  await vi.advanceTimersByTimeAsync(60_000)
  await maintenance.settled()

  expect(readerPrepared).toBe(1)
  expect(stored('oversized')).toBe(1)
  const row = db
    .prepare('SELECT payload_json, output_blob FROM journal_items WHERE item_id=?')
    .get(item.itemId)!
  const restored = readJournalStoredItem(
    db,
    [target.sessionId, target.epoch],
    row.payload_json,
    row.output_blob
  )
  expect(restored).toEqual(item)
})
