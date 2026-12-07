import type { AgentSessionSendResult } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { JournalWorkReader } from '../../agent-session-journal/journal-work-read'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readContextStructuredAgentSessionTurn } from '../observations/structured-agent-session-read-work'
import type { AgentSessionTurnContext, TurnOutcome } from './structured-agent-session-turns'

/** Runs a send, then tells the host's listener of the message it handed over. */
export async function sendTellingAdmitted(
  deps: Pick<StructuredAgentSessionHostDeps, 'onMessageAdmitted'>,
  record: AgentSessionRecord | null,
  params: Parameters<typeof tellSentMessageAdmitted>[2],
  ctx: AgentSessionTurnContext,
  send: () => Promise<TurnOutcome<AgentSessionSendResult>>
): Promise<TurnOutcome<AgentSessionSendResult>> {
  const joining = (await readContextStructuredAgentSessionTurn(ctx)).activeTurnId !== null
  const sent = await send()
  if (sent.ok) {
    tellSentMessageAdmitted(deps, record, params, sent.value, joining)
  }
  return sent
}

/** Tells the host's listener of a message a send handed over. The drain tells a queued one when it
 *  hands it over, handover tells a picked one; a recovery send brings no new message. */
function tellSentMessageAdmitted(
  deps: Pick<StructuredAgentSessionHostDeps, 'onMessageAdmitted'>,
  record: AgentSessionRecord | null,
  params: {
    body: AgentJournalMessageItem
    /** Restart recovery: resumes interrupted work, bringing no new message. */
    continuation?: true
    usageLimitContinuationOfTurnItemId?: string
  },
  sent: AgentSessionSendResult,
  joinsRunningTurn: boolean
): void {
  if (
    record &&
    !('queued' in sent) &&
    !sent.submission?.targetSelection &&
    !params.continuation &&
    params.usageLimitContinuationOfTurnItemId === undefined
  ) {
    deps.onMessageAdmitted?.({
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      clientMessageId: sent.clientMessageId,
      body: params.body,
      joinsRunningTurn
    })
  }
}

/** A picked message's one admission notice: claim and send leave it to its first handover. */
export async function tellPickedMessageAdmitted(
  deps: Pick<StructuredAgentSessionHostDeps, 'onMessageAdmitted'> & {
    record: (sessionId: string) => AgentSessionRecord | null
    readWork: (sessionId: string) => JournalWorkReader
  },
  sessionId: string,
  journal: Pick<AgentSessionJournal, 'reads'>,
  submission: AgentJournalSubmission
): Promise<void> {
  const record = deps.record(sessionId)
  if (!submission.targetSelection || submission.handedOverAt !== undefined || !record) {
    return
  }
  const { clientMessageId } = submission
  const body = await journal.reads.itemBody(agentJournalSubmissionKey(clientMessageId))
  if (body?.kind === 'message' && deps.onMessageAdmitted) {
    const turn = await readContextStructuredAgentSessionTurn({ readWork: deps.readWork(sessionId) })
    deps.onMessageAdmitted({
      sessionId,
      workspaceId: record.location.workspaceId,
      clientMessageId,
      body,
      joinsRunningTurn: turn.activeTurnId !== null
    })
  }
}
