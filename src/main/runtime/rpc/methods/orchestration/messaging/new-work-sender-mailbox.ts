// Where a finished worker's question goes when no one reads its old Run any more: to the chat that
// sent the work its running turn is on. Orca's own journal names that mail, so this never guesses from the
// newest mail; a turn a person or several senders are part of names no one.
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { isReaderlessRun } from '../../../../orchestration/db/questions/readerless-run-questions'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { requireStructuredHost } from '../../../../../bots/hosts/bot-structured-host'
import { isRootTurnRecord, turnMessages } from '../../../../../bots/turns/bot-turn-messages'
import { chatHoldsAgentMail } from '../../../../../bots/chats/bot-chat-mail-hold'
import { createChatOrcaSessionIdResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import { isRunningAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { deletedCoordinatorChat } from './deleted-coordinator-chat'

/** That chat's own address, never a Run it coordinates: a Run can change hands. Null keeps the
 *  question with the asker's Run. */
export async function newWorkSenderMailbox(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  asker: { sessionId: string; orcaSessionId: string; runId: string }
): Promise<string | null> {
  if (!lostItsReader(db, asker.runId)) {
    return null
  }
  const senders = await runningTurnMailSenders(runtime, asker.sessionId).catch(() => null)
  const [sender, ...others] = new Set(senders)
  if (!sender || others.length > 0 || /^(run|dispatch):/.test(sender)) {
    return null
  }
  // Only a chat: a terminal may be a bare shell, or be told only of its own Run's mail.
  const chatMail = runtime.parts.mail.orchestrationStructuredMailboxPointerDelivery
  const chat = chatMail.receiving(sender)
  if (!chat) {
    return null
  }
  const root = createChatOrcaSessionIdResolver()(chat)
  if (
    root === asker.orcaSessionId ||
    [chat, root].some(isBotGroupMemberSession) ||
    (await chatHoldsAgentMail(runtime, chat))
  ) {
    return null
  }
  // The Run may have a coordinator again, or the chat stopped taking mail, after those waits.
  return lostItsReader(db, asker.runId) && chatMail.receiving(sender) === chat ? sender : null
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

/** Who sent the mail that opened or joined the chat's running turn; null when any of its messages is not mail. */
async function runningTurnMailSenders(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<string[] | null> {
  const reads = await (await requireStructuredHost(runtime)).journalReads(sessionId)
  const newestTurn = { latestTurns: 1, turnShape: true, anchorsOnly: true }
  const { snapshot } = await reads
    .operationWindow({ ...newestTurn, indexedOnly: true })
    .catch((error) => {
      // A finished worker's earlier turns can put its newest one past what the indexes answer.
      if (error instanceof Error && error.name === 'JournalWindowNotIndexed') {
        return reads.operationWindow(newestTurn)
      }
      throw error
    })
  const turn = snapshot.items.findLast(isRootTurnRecord)
  if (!turn || !isRunningAgentJournalTurn(turn.body)) {
    return null
  }
  const mail = (turnMessages(snapshot.items, snapshot.submissions, [turn])[0] ?? []).map(
    ({ body }) => (body.kind === 'message' && orchestrationMailNotice(body.from)?.messages) || []
  )
  return mail.every((messages) => messages.length > 0)
    ? mail.flat().map((message) => message.from)
    : null
}
