import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { profileStateAccessBootIdentity } from '../../../persistence/profile-state/access/profile-state-access-identity'
import { providerGroupAbsent } from '../../../provider-process/provider-group-orphan-guard'
import { readPosixProcessRow } from '../../../provider-process/provider-process-row-read'
import { isTransientSqliteContention } from '../../../sqlite/sqlite-read-failure'

export const WSL_HISTORY_INDEXER_MODE = '--history-indexer'

type FenceConnection = {
  db: DatabaseSync
  read: StatementSync
  clear: StatementSync
  armBatch: StatementSync
  consumeBatch: StatementSync
  clearBatch: StatementSync
}

export class WslCodexHistoryIndexerFence {
  private connection: FenceConnection | undefined

  constructor(private readonly directory: string) {}

  private database(): FenceConnection {
    if (this.connection) {
      return this.connection
    }
    const db = new DatabaseSync(join(this.directory, 'indexer.sqlite'))
    try {
      db.exec(`
        PRAGMA busy_timeout = 2000;
        CREATE TABLE IF NOT EXISTS writer (
          slot INTEGER PRIMARY KEY CHECK (slot = 1),
          boot_id TEXT NOT NULL,
          group_id INTEGER NOT NULL CHECK (group_id > 1)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS batch (
          slot INTEGER PRIMARY KEY CHECK (slot = 1),
          token TEXT NOT NULL
        ) STRICT
      `)
      this.connection = {
        db,
        read: db.prepare('SELECT boot_id, group_id FROM writer WHERE slot = 1'),
        clear: db.prepare('DELETE FROM writer WHERE slot = 1 AND boot_id = ? AND group_id = ?'),
        armBatch: db.prepare('INSERT OR REPLACE INTO batch (slot, token) VALUES (1, ?)'),
        consumeBatch: db.prepare('DELETE FROM batch WHERE slot = 1 AND token = ?'),
        clearBatch: db.prepare('DELETE FROM batch WHERE slot = 1')
      }
      return this.connection
    } catch (error) {
      db.close()
      throw error
    }
  }

  canPublish(): boolean {
    try {
      const { db, read, clear, clearBatch } = this.database()
      db.exec('BEGIN IMMEDIATE')
      try {
        const writer = read.get()
        if (writer) {
          const { boot_id, group_id } = writer
          if (typeof boot_id !== 'string' || typeof group_id !== 'number') {
            db.exec('ROLLBACK')
            return false
          }
          const boot = profileStateAccessBootIdentity()
          if ((!boot || boot === boot_id) && !providerGroupAbsent(group_id)) {
            db.exec('ROLLBACK')
            return false
          }
          if (clear.run(boot_id, group_id).changes !== 1) {
            db.exec('ROLLBACK')
            return false
          }
        }
        // Revoke any unconsumed launch token so a delayed indexer cannot start after admission.
        clearBatch.run()
        db.exec('COMMIT')
        return true
      } catch (error) {
        try {
          db.exec('ROLLBACK')
        } catch {}
        throw error
      }
    } catch (error) {
      if (isTransientSqliteContention(error)) {
        return false
      }
      throw error
    }
  }

  async prepareLaunch(command: string): Promise<{ args: string[]; token: string }> {
    const owner = await readPosixProcessRow(process.pid)
    if (!owner || owner === 'unverifiable') {
      throw new Error('WSL history indexer owner could not be verified')
    }
    const token = randomUUID()
    const { db, armBatch } = this.database()
    db.exec('BEGIN IMMEDIATE')
    try {
      armBatch.run(token)
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw error
    }
    return {
      token,
      args: [
        process.argv[1],
        WSL_HISTORY_INDEXER_MODE,
        String(owner.pid),
        owner.startedAt,
        token,
        command
      ]
    }
  }

  /** Atomically prevents unstarted exec or returns the group already committed by this batch. */
  disarmBatch(token: string): number | null {
    const { db, consumeBatch, read } = this.database()
    db.exec('BEGIN IMMEDIATE')
    try {
      if (consumeBatch.run(token).changes === 1) {
        db.exec('COMMIT')
        return null
      }
      const writer = read.get()
      db.exec('COMMIT')
      if (!writer) {
        return null
      }
      const { boot_id, group_id } = writer
      if (typeof boot_id !== 'string' || typeof group_id !== 'number') {
        return null
      }
      const boot = profileStateAccessBootIdentity()
      return !boot || boot === boot_id ? group_id : null
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw error
    }
  }

  async exec(args: string[]): Promise<void> {
    const [owner, startedAt, token, command] = args
    const pid = Number(owner)
    const boot = profileStateAccessBootIdentity()
    const self = await readPosixProcessRow(process.pid)
    const checkOwner = async (): Promise<void> => {
      const row = await readPosixProcessRow(pid)
      if (!row || row === 'unverifiable' || row.zombie || row.startedAt !== startedAt) {
        throw new Error('WSL history indexer owner retired before execution')
      }
    }
    if (
      !boot ||
      !self ||
      self === 'unverifiable' ||
      self.pgid !== self.pid ||
      !Number.isSafeInteger(pid) ||
      pid < 2 ||
      !startedAt ||
      !token ||
      command === undefined ||
      !process.execve
    ) {
      throw new Error('WSL history indexer could not record its process group')
    }
    await checkOwner()
    // Atomically verify the batch is still armed and record the group before exec.
    const { db, consumeBatch } = this.database()
    db.exec('BEGIN IMMEDIATE')
    try {
      if (consumeBatch.run(token).changes !== 1) {
        throw new Error('WSL history indexer batch was disarmed before execution')
      }
      db.prepare('INSERT INTO writer (slot, boot_id, group_id) VALUES (1, ?, ?)').run(
        boot,
        self.pgid
      )
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw error
    } finally {
      this.close()
    }
    await checkOwner()
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([, value]) => value !== undefined)
    )
    process.execve('/bin/sh', ['/bin/sh', '-c', command], env)
  }

  close(): void {
    this.connection?.db.close()
    this.connection = undefined
  }
}
