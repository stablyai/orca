import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { writeJournalDomainCurrentItem } from '../journal-domain-current-item'
import { runBackgroundJournalVacuumWorker } from '../journal-vacuum-worker-runner'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from './journal-domain-database'
import {
  JOURNAL_DERIVED_JSON_CLEANUP_CURSOR,
  JOURNAL_STORED_OUTPUT_V2_CURSOR,
  applyPendingJournalVacuumSwap,
  prepareJournalVacuumSnapshot,
  stageJournalVacuumSnapshot
} from './journal-domain-vacuum-compaction'
import {
  journalDomainPendingCompactPath,
  writePendingSwapManifest
} from './journal-domain-vacuum-manifest'

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    cleanup()
  }
})

function tempStateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-vacuum-swap-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function seedReadyStore(db: Database.Database): void {
  db.exec('BEGIN')
  try {
    db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)').run(
      'chat-1',
      '{"title":"snapshot"}'
    )
    db.prepare(
      'INSERT INTO journal_chat_state (session_id, workspace_id, epoch) VALUES (?, ?, ?)'
    ).run('chat-1', 'ws-1', 'epoch-1')
    writeJournalDomainCurrentItem(
      db,
      { sessionId: 'chat-1', epoch: 'epoch-1' },
      {
        item: {
          itemId: 'item-1',
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'hello' }] }
        },
        hidden: false,
        ownerFence: 1
      }
    )
    const maxRowId = Number(db.prepare('SELECT MAX(rowid) AS m FROM journal_items').get()?.m ?? 0)
    const setMeta = db.prepare(
      'INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)'
    )
    setMeta.run(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR, String(maxRowId))
    setMeta.run(JOURNAL_STORED_OUTPUT_V2_CURSOR, String(maxRowId))
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

describe('journal domain vacuum swap concurrency invariants', () => {
  it('preserves live POSIX SQLite fcntl locks across prepare and stage', async () => {
    if (process.platform === 'win32') {
      return
    }
    const dir = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(dir)
    const { db } = openJournalDomainDatabase(dbPath)
    try {
      seedReadyStore(db)
      const probeExternalExclusive = (): string => {
        const res = spawnSync(
          process.execPath,
          [
            '-e',
            `const { DatabaseSync } = require('node:sqlite');
             const c = new DatabaseSync(process.argv[1]);
             try {
               c.exec('PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;');
               c.exec('ROLLBACK');
               process.stdout.write('acquired');
             } catch {
               process.stdout.write('blocked');
             } finally {
               c.close();
             }`,
            dbPath
          ],
          { encoding: 'utf8' }
        )
        return res.stdout.trim()
      }

      expect(probeExternalExclusive()).toBe('blocked')
      const prepared = prepareJournalVacuumSnapshot({ db, dbPath, commitRevision: 0 })
      expect(prepared.status).toBe('prepared')
      expect(probeExternalExclusive()).toBe('blocked')
      if (prepared.status !== 'prepared') {
        return
      }

      const outcome = await runBackgroundJournalVacuumWorker({
        sourcePath: dbPath,
        runId: 42,
        doneStamp: '2026-01-01T00:00:00.000Z',
        expectedStatRevision: prepared.statRevision,
        signal: new AbortController().signal
      })
      expect(outcome.status).toBe('done')
      if (outcome.status !== 'done') {
        return
      }

      const staged = stageJournalVacuumSnapshot({
        db,
        dbPath,
        currentCommitRevision: 0,
        stage: {
          compactPath: outcome.compactPath,
          doneStamp: '2026-01-01T00:00:00.000Z',
          compactSize: outcome.compactSize,
          beforeBytes: prepared.beforeBytes,
          commitRevision: 0,
          dataVersion: prepared.dataVersion,
          fileRevision: { ...prepared.statRevision, changeCounter: outcome.changeCounter },
          logicalRevision: outcome.logicalRevision
        }
      })
      expect(staged).toBe(true)
      expect(probeExternalExclusive()).toBe('blocked')
    } finally {
      db.close()
    }
  })

  it('rolls back Windows swap if an external SQLite writer commits before isolation rename', async () => {
    const dir = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(dir)
    const { db } = openJournalDomainDatabase(dbPath)
    let prepared: ReturnType<typeof prepareJournalVacuumSnapshot>
    try {
      seedReadyStore(db)
      prepared = prepareJournalVacuumSnapshot({ db, dbPath, commitRevision: 0 })
    } finally {
      db.close()
    }
    expect(prepared.status).toBe('prepared')
    if (prepared.status !== 'prepared') {
      return
    }
    const outcome = await runBackgroundJournalVacuumWorker({
      sourcePath: dbPath,
      runId: 7,
      doneStamp: '2026-01-01T00:00:00.000Z',
      expectedStatRevision: prepared.statRevision,
      signal: new AbortController().signal
    })
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') {
      return
    }
    renameSync(outcome.compactPath, journalDomainPendingCompactPath(dbPath))
    writePendingSwapManifest(dbPath, {
      version: 1,
      compactFile: '.journal-domain-compact-pending.db',
      doneStamp: '2026-01-01T00:00:00.000Z',
      compactSize: outcome.compactSize,
      beforeBytes: prepared.beforeBytes,
      fileRevision: { ...prepared.statRevision, changeCounter: outcome.changeCounter },
      logicalRevision: outcome.logicalRevision
    })

    let injected = false
    const result = applyPendingJournalVacuumSwap(dbPath, {
      platform: 'win32',
      rename(from, to) {
        if (!injected && from === dbPath) {
          injected = true
          const ext = spawnSync(
            process.execPath,
            [
              '-e',
              `const { DatabaseSync } = require('node:sqlite');
               const c = new DatabaseSync(process.argv[1]);
               c.prepare('UPDATE agent_session_records SET record_json = ? WHERE session_id = ?')
                 .run('{"title":"external-win-commit"}', 'chat-1');
               c.close();`,
              dbPath
            ],
            { encoding: 'utf8' }
          )
          if (ext.status !== 0) {
            throw new Error(ext.stderr)
          }
        }
        renameSync(from, to)
      }
    })
    expect(result).toEqual({ status: 'discarded', reason: 'file-revision-changed' })
    expect(existsSync(dbPath)).toBe(true)

    const reopened = new Database(dbPath)
    try {
      expect(
        reopened
          .prepare('SELECT record_json FROM agent_session_records WHERE session_id = ?')
          .get('chat-1')
      ).toEqual({ record_json: '{"title":"external-win-commit"}' })
    } finally {
      reopened.close()
    }
  })
})
