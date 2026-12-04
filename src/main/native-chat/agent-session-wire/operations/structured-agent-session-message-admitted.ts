import {
  forgetNativeChatPrompt,
  rememberNativeChatPrompt
} from '../../../telemetry/native-chat-prompt-submissions'
import type { AgentSessionSendResult } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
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
  const needsJoiningCheck =
    Boolean(record && deps.onMessageAdmitted) &&
    !params.continuation &&
    params.usageLimitContinuationOfTurnItemId === undefined
  const joining = needsJoiningCheck
    ? (await readContextStructuredAgentSessionTurn(ctx)).activeTurnId !== null
    : false
  const sent = await send()
  if (sent.ok) {
    tellSentMessageAdmitted(deps, record, params, sent.value, joining)
  }
  return sent
}

/** Runs send admission with prompt-submission telemetry tracking and cleanup on refusal/throw. */
export async function runTrackedAgentSessionSend(
  deps: Pick<StructuredAgentSessionHostDeps, 'onMessageAdmitted'>,
  record: AgentSessionRecord | null,
  params: Parameters<typeof sendTellingAdmitted>[2] & {
    envelope: { clientOperationId: string }
    userSend?: boolean
    admitted?: () => void
  },
  caller: {
    userClient?: Parameters<typeof rememberNativeChatPrompt>[3]
    telemetryOwnerKey?: string
  },
  ctx: AgentSessionTurnContext,
  send: () => Promise<TurnOutcome<AgentSessionSendResult>>
): Promise<TurnOutcome<AgentSessionSendResult>> {
  const id = params.envelope.clientOperationId
  const tracked = Boolean(params.userSend && !params.body.command)
  if (tracked) {
    rememberNativeChatPrompt(
      ctx.journal,
      id,
      ctx.agent,
      caller.userClient,
      caller.telemetryOwnerKey
    )
  }
  try {
    const sent = await sendTellingAdmitted(deps, record, params, ctx, send)
    if (sent.ok) {
      params.admitted?.()
    } else if (tracked) {
      forgetNativeChatPrompt(ctx.journal, id)
    }
    return sent
  } catch (error) {
    if (
      tracked &&
      !(await ctx.journal.reads.submission(id)) &&
      !(await ctx.journal.queuedMessages.get(id))
    ) {
      forgetNativeChatPrompt(ctx.journal, id)
    }
    throw error
  }
}

/** Tells the host's listener of a message a send handed over. The drain tells a queued one when it
 *  hands it over; a recovery send brings no new message. */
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
