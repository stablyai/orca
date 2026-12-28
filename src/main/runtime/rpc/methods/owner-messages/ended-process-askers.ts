// Reopens questions whose hand-typed asker ended without reading the answer: its terminal outlives it, so
// only the process table tells.
import {
  readUnreadAnswerAskers,
  withdrawAnswersOfGoneAskers
} from '../../../orchestration/db/owner-messages/owner-answer-withdrawal'
import { AGENT_PROCESS_MARK_PREFIX } from '../../../orchestration/terminal-authority/asking-agent-confirmation'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { getFreshShellForegroundSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import { handTypedAgentStillRuns, type ReadProcessTable } from './hand-typed-agent-caller'

export async function takeBackAnswersOfEndedProcessAskers(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  readProcessTable: ReadProcessTable = getFreshShellForegroundSnapshot
): Promise<void> {
  const askers = readUnreadAnswerAskers(db).filter((asker) =>
    asker.asker_launch_hash?.startsWith(AGENT_PROCESS_MARK_PREFIX)
  )
  // One table for them all, read only once some terminal needs it.
  let table: ReturnType<ReadProcessTable> | undefined
  const ended = new Set<string>()
  for (const { pane_key, asker_incarnation, asker_launch_hash, mail_id } of askers) {
    if (!pane_key || !asker_incarnation || !asker_launch_hash) {
      continue
    }
    const runs = await handTypedAgentStillRuns(
      runtime,
      { paneKey: pane_key, processIncarnation: asker_incarnation, agentMark: asker_launch_hash },
      () => (table ??= readProcessTable())
    )
    if (runs === false) {
      ended.add(mail_id)
    }
  }
  if (ended.size > 0 && !db.isClosed) {
    // By its mail, so an answer given again while the processes were read stays.
    withdrawAnswersOfGoneAskers(db, (asker) => ended.has(asker.mail_id))
  }
}
