import { setTimeout as delay } from 'node:timers/promises'
import { isTransientSqliteContention } from './sqlite-read-failure'
import { loadDatabaseSync } from './sync-database-runtime'

// SQLite holds the OS writer lock across replacement retries and releases it even on process death.
export function withFileWriterLock<T>(path: string, update: () => T): T {
  const DatabaseSync = loadDatabaseSync()
  const lock = new DatabaseSync(`${path}.lock`, { timeout: 0 })
  try {
    lock.exec('BEGIN IMMEDIATE')
    return update()
  } finally {
    lock.close()
  }
}

// Never wait inside SQLite on the main thread. Retry the entire read-modify-write.
export async function retryFileWriterLock<T>(
  attempt: (retry: boolean) => T | Promise<T>
): Promise<T> {
  const deadline = performance.now() + 1_000
  for (let count = 0; ; count++) {
    try {
      return await attempt(count > 0)
    } catch (error) {
      if (!isTransientSqliteContention(error) || performance.now() >= deadline) {
        throw error
      }
      await delay(Math.min(4 * 2 ** count, 64))
    }
  }
}
