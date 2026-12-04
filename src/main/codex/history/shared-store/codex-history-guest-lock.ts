import { DatabaseSync } from 'node:sqlite'
import { isTransientSqliteContention } from '../../../sqlite/sqlite-read-failure'

/** SQLite holds the guest's kernel file lock until rollback or process death. */
export class CodexHistoryGuestLock {
  private readonly connection: DatabaseSync

  constructor(
    path: string,
    timeout = 0,
    private readonly canRun?: () => boolean
  ) {
    this.connection = new DatabaseSync(path, { timeout })
  }

  async run<T>(job: () => Promise<T>): Promise<T | null> {
    try {
      this.connection.exec('BEGIN IMMEDIATE')
    } catch (error) {
      if (isTransientSqliteContention(error)) {
        return null
      }
      throw error
    }
    try {
      return !this.canRun || this.canRun() ? await job() : null
    } finally {
      this.connection.exec('ROLLBACK')
    }
  }

  close(): void {
    this.connection.close()
  }
}
