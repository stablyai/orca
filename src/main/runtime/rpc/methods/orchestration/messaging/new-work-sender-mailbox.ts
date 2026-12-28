// Where a finished worker's question goes when no one reads its old Run any more: to the chat that
// sent the work its running turn is on. Orca's own journal names that mail, so this never guesses from the
// newest mail; a turn a person or several senders are part of names no one.
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { isReaderlessRun } from '../../../../orchestration/db/questions/readerless-run-questions'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { requireStructuredHost } from '../../../../../bots/hosts/bot-structured-host'
import { isRootTurnRecord, turnMessages } from '../../../../../bots/turns/bot-turn-messages'
import { mailIdsOf } from '../../../../../bots/turns/bot-turn-window'
import { isRunningAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { deletedCoordinatorChat } from './deleted-coordinator-chat'

/** That chat's own address, never a Run it coordinates: a Run can change hands. Null keeps the
 *  question with the asker's Run. */
export async function newWorkSenderMailbox(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  asker: { sessionId: string; runId: string }
): Promise<string | null> {
  if (!lostItsReader(db, asker.runId)) {
    return null
  }
  const mailIds = await runningTurnMailIds(runtime, asker.sessionId).catch(() => null)
  // The Run may have a coordinator again after that wait.
  if (!mailIds || !lostItsReader(db, asker.runId)) {
    return null
  }
  const [sender, ...others] = new Set(mailIds.map((id) => db.inbox.getMessageById(id)?.from_handle))
  if (!sender || others.length > 0 || /^(run|dispatch):/.test(sender)) {
    return null
  }
  // Only a chat: a terminal may be a bare shell, or be told only of its own Run's mail.
  return typeof structuredMailboxCustody(sender, db) === 'object' ? sender : null
}

/** No coordinator, a deleted chat, or a released worker whose chat mail can't reach. */
function lostItsReader(db: OrchestrationDb, runId: string): boolean {
  const run = db.runs.getRun(runId)
  if (!run) {
    return false
  }
  if (isReaderlessRun(run, deletedCoordinatorChat(run))) {
    return true
  }
  const handle = run.coordinator_handle
  return (
    handle !== null &&
    db.workerTerminals.getWorkerTerminalResourceByHandle(handle)?.release_state === 'released' &&
    structuredMailboxCustody(`run:${runId}`, db) === 'elsewhere'
  )
}

/** The mail that opened or joined the chat's running turn; null when any of its messages is not mail. */
async function runningTurnMailIds(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<string[] | null> {
  const reads = await (await requireStructuredHost(runtime)).journalReads(sessionId)
  const { snapshot } = await reads.operationWindow({
    latestTurns: 1,
    turnShape: true,
    anchorsOnly: true
  })
  const turn = snapshot.items.findLast(isRootTurnRecord)
  if (!turn || !isRunningAgentJournalTurn(turn.body)) {
    return null
  }
  const mail = (turnMessages(snapshot.items, snapshot.submissions, [turn])[0] ?? []).map((item) =>
    mailIdsOf(item.body)
  )
  return mail.length > 0 && mail.every((ids) => ids.length > 0) ? mail.flat() : null
}
