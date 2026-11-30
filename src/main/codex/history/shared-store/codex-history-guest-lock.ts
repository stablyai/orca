import { DatabaseSync } from 'node:sqlite'

/** SQLite holds the guest's kernel file lock until rollback or process death. */
export class CodexHistoryGuestLock {
  private readonly connection: DatabaseSync

  constructor(path: string, timeout = 0) {
    this.connection = new DatabaseSync(path, { timeout })
  }

  async run<T>(job: () => Promise<T>): Promise<T | null> {
    try {
      this.connection.exec('BEGIN IMMEDIATE')
    } catch (error) {
      const code = (error as { errcode?: number }).errcode
      if (code === 5 || code === 6) {
        return null
      }
      throw error
    }
    try {
      return await job()
    } finally {
      this.connection.exec('ROLLBACK')
    }
  }

  close(): void {
    this.connection.close()
  }
}
