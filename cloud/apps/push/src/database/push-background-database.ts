import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'

// Matches the pool's own connection timeout, so a stalled database still fails callers promptly.
const CONNECTION_WAIT_MS = 2_000

// Everything except session checks shares poolMax - 1 connections. Every request needs a session
// check, a single short read; queued behind sends for a connection, checks pile up and are refused.
export function reserveSessionConnection(database: PushDatabase, poolMax: number): PushDatabase {
  return limitPushDatabaseConcurrency(database, Math.max(1, poolMax - 1), CONNECTION_WAIT_MS)
}

// Caps worker and prune traffic one lower again, so sends and registrations always find one too.
export function reserveRequestConnection(database: PushDatabase, poolMax: number): PushDatabase {
  return limitPushDatabaseConcurrency(database, Math.max(1, poolMax - 2))
}

export function limitPushDatabaseConcurrency(
  database: PushDatabase,
  capacity: number,
  maxWaitMs?: number
): PushDatabase {
  let active = 0
  const waiting: (() => void)[] = []
  const takeTurn = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined
      const admitted = (): void => {
        clearTimeout(timer)
        resolve()
      }
      waiting.push(admitted)
      if (maxWaitMs === undefined) {
        return
      }
      timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(admitted), 1)
        reject(new Error('push_database_connection_timeout'))
      }, maxWaitMs)
    })
  const admit = async <T>(run: () => Promise<T>): Promise<T> => {
    if (active >= capacity) {
      await takeTurn()
    } else {
      active++
    }
    try {
      return await run()
    } finally {
      const next = waiting.shift()
      if (next) {
        next()
      } else {
        active--
      }
    }
  }
  return {
    dialect: database.dialect,
    query: (sql, params) => admit(() => database.query(sql, params)),
    transaction: (operation) => admit(() => database.transaction(operation)),
    lockQuotaScope: (key) => database.lockQuotaScope(key),
    tryLockScope: (key) => database.tryLockScope(key),
    tryLockSharedScope: (key) => database.tryLockSharedScope(key),
    afterCommit: (fn) => database.afterCommit(fn),
    close: () => database.close()
  }
}
