import type { PushDatabase } from './push-database.js'
import { ConnectionGate } from './connection-gate.js'

type Admit = <T>(run: () => Promise<T>) => Promise<T>

export function limitPushDatabaseConcurrency(
  database: PushDatabase,
  capacity: number
): PushDatabase {
  const gate = new ConnectionGate(capacity)
  const admit: Admit = (run) => gate.run(run)
  return admitPushDatabase(database, { query: admit, transaction: admit })
}

// Gates each lone query and each whole transaction, not the queries inside one.
export function admitPushDatabase(
  database: PushDatabase,
  admit: { query: Admit; transaction: Admit }
): PushDatabase {
  return {
    dialect: database.dialect,
    query: (sql, params) => admit.query(() => database.query(sql, params)),
    transaction: (operation) => admit.transaction(() => database.transaction(operation)),
    lockQuotaScope: (key) => database.lockQuotaScope(key),
    tryLockScope: (key) => database.tryLockScope(key),
    tryLockSharedScope: (key) => database.tryLockSharedScope(key),
    close: () => database.close()
  }
}
