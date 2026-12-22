import type { AgentSessionSendResult } from '../../../../shared/agent-session/agent-session-wire'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentSessionHandoverContext,
  StructuredAgentSessionHostDeps
} from '../host/structured-agent-session-host-types'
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

/** Tells the host's listener of a queued card handed over: one the drain claims, or a person's steer
 *  a Send now hands over ahead of its card. */
export function tellQueuedMessageAdmitted(
  deps: Pick<StructuredAgentSessionHostDeps, 'onMessageAdmitted'>,
  sessionId: string,
  record: AgentSessionRecord | null,
  claimed: { clientMessageId: string; body: AgentJournalMessageItem; steer: boolean }
): void {
  if (record) {
    deps.onMessageAdmitted?.({
      sessionId,
      workspaceId: record.location.workspaceId,
      clientMessageId: claimed.clientMessageId,
      body: claimed.body,
      joinsRunningTurn: claimed.steer
    })
  }
}

/** A picked message's one admission notice: claim and send leave it to its first handover. */
export function tellPickedMessageAdmitted(
  ctx: Pick<AgentSessionHandoverContext, 'sessionId' | 'record' | 'onMessageAdmitted'>,
  submission: AgentJournalSubmission,
  body: AgentJournalMessageItem,
  joinsRunningTurn: boolean
): void {
  const workspaceId = ctx.record?.()?.location.workspaceId
  // Direct Send now and Retry submissions skip the notice, matching unpicked cards.
  const directQueuedSend =
    submission.queuedMessageId !== undefined && submission.origin === 'client'
  if (
    submission.targetSelection &&
    submission.handedOverAt === undefined &&
    !directQueuedSend &&
    workspaceId
  ) {
    ctx.onMessageAdmitted?.({
      sessionId: ctx.sessionId,
      workspaceId,
      clientMessageId: submission.clientMessageId,
      body,
      joinsRunningTurn
    })
  }
}
