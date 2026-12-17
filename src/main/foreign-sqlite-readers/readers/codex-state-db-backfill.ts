import type { CodexStateDbPath } from '../foreign-sqlite-reader-protocol'
import {
  codexStateDbBackfillPendingStateFromStatus,
  readCodexStateDbBackfillStatus
} from '../../codex/history/index/codex-state-db'
import type { CodexStateDbBackfillRead } from '../codex-state-db-backfill-result'

/** Worker only: a WSL home's directory listings, config read and SQLite open all cross 9P. */
export function readCodexStateDbBackfillInWorker(request: {
  codexHomePath: string
  sqliteHomeEnv: string | null
  stateDbPaths?: CodexStateDbPath[]
  countSessions: boolean
}): CodexStateDbBackfillRead {
  const status = readCodexStateDbBackfillStatus(
    request.codexHomePath,
    request.sqliteHomeEnv,
    request.stateDbPaths
  )
  return {
    status,
    pending: request.countSessions
      ? codexStateDbBackfillPendingStateFromStatus(request.codexHomePath, status)
      : null
  }
}
