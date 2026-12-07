import type { AgentSessionSendResult } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { readContextStructuredAgentSessionTurn } from '../observations/structured-agent-session-read-work'
import type { AgentSessionTurnContext, TurnOutcome } from './structured-agent-session-turns'

/** A message a session took, as its host admitted it. */
export type AdmittedMessage = {
  sessionId: string
  workspaceId: string
  /** The send's id; its journal item is `agentJournalSubmissionKey(clientMessageId)`. */
  clientMessageId: string
  body: AgentJournalMessageItem
  /** Sent into the running turn rather than opening one. */
  joinsRunningTurn: boolean
}

type AdmittedDeps = { onMessageAdmitted?: (message: AdmittedMessage) => void }

/** Runs a send, then tells the host's listener of the message it handed over. */
export async function sendTellingAdmitted(
  deps: AdmittedDeps,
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
 *  hands it over; a recovery send brings no new message. */
function tellSentMessageAdmitted(
  deps: AdmittedDeps,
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
