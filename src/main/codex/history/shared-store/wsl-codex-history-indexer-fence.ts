import { join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { profileStateAccessBootIdentity } from '../../../persistence/profile-state/access/profile-state-access-identity'
import { providerGroupAbsent } from '../../../provider-process/provider-group-orphan-guard'
import { readPosixProcessRow } from '../../../provider-process/provider-process-row-read'
import { isTransientSqliteContention } from '../../../sqlite/sqlite-read-failure'

export const WSL_HISTORY_INDEXER_MODE = '--history-indexer'

type FenceConnection = { db: DatabaseSync; read: StatementSync; clear: StatementSync }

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
        CREATE TABLE IF NOT EXISTS writer (
          slot INTEGER PRIMARY KEY CHECK (slot = 1),
          boot_id TEXT NOT NULL,
          group_id INTEGER NOT NULL CHECK (group_id > 1)
        ) STRICT
      `)
      this.connection = {
        db,
        read: db.prepare('SELECT boot_id, group_id FROM writer WHERE slot = 1'),
        clear: db.prepare('DELETE FROM writer WHERE slot = 1 AND boot_id = ? AND group_id = ?')
      }
      return this.connection
    } catch (error) {
      db.close()
      throw error
    }
  }

  canPublish(): boolean {
    try {
      const { read, clear } = this.database()
      const writer = read.get()
      if (!writer) {
        return true
      }
      const { boot_id, group_id } = writer
      if (typeof boot_id !== 'string' || typeof group_id !== 'number') {
        return false
      }
      const boot = profileStateAccessBootIdentity()
      if ((!boot || boot === boot_id) && !providerGroupAbsent(group_id)) {
        return false
      }
      return clear.run(boot_id, group_id).changes === 1
    } catch (error) {
      if (isTransientSqliteContention(error)) {
        return false
      }
      throw error
    }
  }

  async launchArgs(command: string): Promise<string[]> {
    const owner = await readPosixProcessRow(process.pid)
    if (!owner || owner === 'unverifiable') {
      throw new Error('WSL history indexer owner could not be verified')
    }
    return [process.argv[1], WSL_HISTORY_INDEXER_MODE, String(owner.pid), owner.startedAt, command]
  }

  async exec(args: string[]): Promise<void> {
    const [owner, startedAt, command] = args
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
      command === undefined ||
      !process.execve
    ) {
      throw new Error('WSL history indexer could not record its process group')
    }
    await checkOwner()
    // Record the group before exec so it still fences successors if the guest owner dies.
    const { db } = this.database()
    db.prepare('INSERT INTO writer (slot, boot_id, group_id) VALUES (1, ?, ?)').run(boot, self.pgid)
    this.close()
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
