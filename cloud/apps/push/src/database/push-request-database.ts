import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'
import { ConnectionGate } from './connection-gate.js'
import { admitPushDatabase } from './push-background-database.js'

// The pool's own connection timeout.
export const REQUEST_CONNECTION_WAIT_MS = 2_000
export const REQUEST_WAITERS_PER_CONNECTION = 8

// pg reports these before handing over a connection, so nothing has run.
const CONNECTION_TIMEOUT_MESSAGES = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
  'timeout expired'
])

// Nothing was committed, so the caller may safely repeat the whole request.
export class PushDatabaseBusyError extends Error {
  override readonly name = 'PushDatabaseBusyError'
}

export type PushRequestDatabases = {
  // For a request that has committed nothing: a full or slow queue refuses it as busy.
  fresh: PushDatabase
  // For a request that may have committed: never refused, and a timeout is an ordinary failure.
  committed: PushDatabase
}

export function openPushRequestDatabases(
  database: PushDatabase,
  capacity: number
): PushRequestDatabases {
  const gate = new ConnectionGate(capacity)
  const freshWait = {
    maxWaiting: capacity * REQUEST_WAITERS_PER_CONNECTION,
    maxWaitMs: REQUEST_CONNECTION_WAIT_MS,
    onFull: () => new PushDatabaseBusyError('request_queue_full'),
    onTimeout: () => new PushDatabaseBusyError('request_queue_timeout')
  }
  const committedWait = {
    first: true,
    maxWaiting: Infinity,
    maxWaitMs: REQUEST_CONNECTION_WAIT_MS,
    onFull: () => new Error('request_queue_full'),
    onTimeout: () => new Error('request_queue_timeout')
  }
  const admitFresh =
    (first: boolean) =>
    async <T>(run: () => Promise<T>): Promise<T> => {
      try {
        return await gate.run(run, { ...freshWait, first })
      } catch (error) {
        throw isConnectionTimeout(error)
          ? new PushDatabaseBusyError('connection_timeout', { cause: error })
          : error
      }
    }
  const admitCommitted = async <T>(run: () => Promise<T>): Promise<T> =>
    await gate.run(run, committedWait)
  return {
    // A send or registration looks up, then saves: finish started ones before admitting new lookups.
    fresh: admitPushDatabase(database, { query: admitFresh(false), transaction: admitFresh(true) }),
    committed: admitPushDatabase(database, { query: admitCommitted, transaction: admitCommitted })
  }
}

function isConnectionTimeout(error: unknown): boolean {
  return error instanceof Error && CONNECTION_TIMEOUT_MESSAGES.has(error.message)
}
