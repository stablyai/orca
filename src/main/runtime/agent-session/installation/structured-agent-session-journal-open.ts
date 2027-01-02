import { setEnvironmentData } from 'node:worker_threads'
import { onHostShutdown } from '../../../host/host-shutdown-state'
import { stopJournalLockRetries } from '../../../native-chat/agent-session-journal/sql-writer/journal-sql-owner-worker'
import { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import {
  JOURNAL_HOST_START,
  journalDamageMarkPath
} from '../../../native-chat/agent-session-journal/database/journal-host-database'
import { legacyFilePresent } from '../../../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-files'
import { journalOpenRefusalError } from '../../../native-chat/agent-session-journal/replay/journal-open-failure'
import { recordStructuredAgentSessionHostInstallRefusal } from './structured-agent-session-host-refusal'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'

onHostShutdown(stopJournalLockRetries)
setEnvironmentData(JOURNAL_HOST_START, String(performance.timeOrigin))

// Repeated requests retry journal open; log each distinct failure once, including its stack.
let lastLoggedOpenFailure: string | null = null

function logOpenFailureOnce(logger: StructuredAgentSessionLogger, error: unknown): void {
  const failure =
    error instanceof Error
      ? `${'code' in error ? String(error.code) : ''}:${error.message}`
      : String(error)
  if (failure === lastLoggedOpenFailure) {
    return
  }
  lastLoggedOpenFailure = failure
  logger.error('opening the chat journal database failed', {
    scope: 'journal-database-open',
    error
  })
}

/** Record the journal refusal for the gate and throw; the next install retries.
 *  The successful record-store slot starts maintenance after installation and store construction.
 *  A load failure closes the opened owner through `closeFailedOpen` when one retains failed closes. */
export async function openStructuredAgentSessionSqlJournalDatabase(
  args: {
    stateDirectory: string
    logger: StructuredAgentSessionLogger
    onStage?: (stage: string) => void
    closeFailedOpen?: (database: JournalSqlDatabase) => Promise<void>
  } & Pick<
    Parameters<typeof JournalSqlDatabase.open>[1],
    'writerPath' | 'readerPath' | 'onMaintenanceTick'
  >,
  repaired = false
): Promise<{
  journalDatabase: JournalSqlDatabase
  records: Awaited<ReturnType<JournalSqlDatabase['installRecords']>>
}> {
  // Opening again repairs it on the writer worker; once, so a repair that fails never loops.
  const repairDue = async () =>
    !repaired &&
    process.platform !== 'win32' &&
    (await legacyFilePresent(journalDamageMarkPath(args.stateDirectory)))
  let journalDatabase: JournalSqlDatabase | undefined
  try {
    args.onStage?.('opening chat journal worker')
    journalDatabase = await JournalSqlDatabase.open(args.stateDirectory, {
      writerPath: args.writerPath,
      readerPath: args.readerPath,
      onMaintenanceTick: args.onMaintenanceTick,
      onMaintenanceError: (error, sessionId) =>
        args.logger.error('maintaining the chat journal database failed', {
          scope: 'journal-database-maintenance',
          sessionId,
          error
        })
    })
    args.onStage?.('loading chat records')
    const records = await journalDatabase.installRecords()
    if (await repairDue()) {
      throw new Error('the chat journal database is damaged')
    }
    recordStructuredAgentSessionHostInstallRefusal(null)
    lastLoggedOpenFailure = null
    return { journalDatabase, records }
  } catch (error) {
    logOpenFailureOnce(args.logger, error)
    const repair = await repairDue()
    const refusal = journalOpenRefusalError(error)
    if (!repair) {
      recordStructuredAgentSessionHostInstallRefusal(refusal)
    }
    if (journalDatabase) {
      await (args.closeFailedOpen ?? ((database) => database.close()))(journalDatabase)
    }
    if (repair) {
      return openStructuredAgentSessionSqlJournalDatabase(args, true)
    }
    throw refusal
  }
}
