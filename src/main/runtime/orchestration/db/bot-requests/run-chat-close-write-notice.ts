import type Database from '../../../../sqlite/sync-database'
import { revokeRunChatClosePublications } from '../../../agent-session/agent-session-publication-fence'
import { sessionAwaitsMailSql } from './bot-request-sender-pending'

const NOTICE = 'orca_run_chat_close_source_write'
const installed = new WeakSet<Database.Database>()

/** Include the Run addresses used to retarget stored mail as well as every arm of the hold query. */
export function runChatCloseSourceTables(): ReadonlySet<string> {
  return new Set([
    ...Array.from(
      sessionAwaitsMailSql(1).matchAll(/\b(?:FROM|JOIN)\s+([a-z_][a-z_0-9]*)\b/gi),
      ([, table]) => table!
    ),
    'run_coordinator_handles'
  ])
}

export function installRunChatCloseWriteNotice(db: Database.Database): void {
  if (installed.has(db)) {
    return
  }
  if (db.isTransaction) {
    throw new Error('Run chat close requires an idle orchestration writer')
  }
  db.function(NOTICE, () => {
    revokeRunChatClosePublications()
    return null
  })
  db.exec(
    [...runChatCloseSourceTables()]
      .flatMap((table) =>
        ['INSERT', 'UPDATE', 'DELETE'].map(
          (operation) => `
        CREATE TEMP TRIGGER IF NOT EXISTS ${NOTICE}_${table}_${operation}
        AFTER ${operation} ON main.${table}
        BEGIN SELECT ${NOTICE}(); END;
      `
        )
      )
      .join('')
  )
  installed.add(db)
}
