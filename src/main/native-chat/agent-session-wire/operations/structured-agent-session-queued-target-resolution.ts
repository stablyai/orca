import { openCodeContinuationStartFailed } from '../../../telemetry/native-chat-switch-outcome'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionFailureFact,
  type AgentSessionAgentSwitchFailureCause
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { isAgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  restoreJournalSqlFailure,
  type JournalWriterSettled
} from '../../agent-session-journal/journal-sql-failure'
import { queuedForSavedAgent } from '../../agent-session-journal/queued-messages/queued-message-table'
import { clearMatchingStagedTargetOnSwitchFailure } from './structured-agent-session-target-selection'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  hostSupportsTargetAgent,
  sessionProviderSwitchOwedWorkBlock,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'
import { reportBotComposerSwitchRefusal } from '../../../telemetry/bot-outcomes'
import {
  providerDisplayName,
  queuedPickApprovalRefusal,
  queuedPickPermissionMode
} from './structured-agent-session-provider-handoff'

export class QueuedSwitchFailure extends Error {
  constructor(readonly causeCode?: AgentSessionAgentSwitchFailureCause) {
    super(causeCode ?? 'failed')
  }
}

export function switchLookupFailureCause(
  error: unknown
): AgentSessionAgentSwitchFailureCause | undefined {
  if (error instanceof QueuedSwitchFailure) {
    return error.causeCode
  }
  const r = isAgentSessionRefusalError(error) ? error.refusal : undefined
  if (r?.code === 'structured_agent_session_unsupported') {
    return 'unavailable'
  }
  return r?.code === 'agent_session_operation_invalid' && r.details?.reason === 'notSignedIn'
    ? 'noAccount'
    : undefined
}

export async function resolveQueuedStructuredAgentSessionTarget(
  context: ProviderSwitchHostContext,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection
): Promise<AgentSessionAccountHome | null> {
  const record = context.deps.store.getRecord(sessionId)
  if (
    !record ||
    (target.agent === record.provider && context.deps.openCodeProfileStatus?.(record) !== 'removed')
  ) {
    return null
  }
  if (!hostSupportsTargetAgent(context.deps, record, target.agent)) {
    throw new QueuedSwitchFailure('unavailable')
  }
  const resolveHome = context.deps.resolveSwitchAccountHome
  if (!resolveHome) {
    throw new QueuedSwitchFailure('noAccount')
  }
  try {
    const mode = queuedPickPermissionMode(
      target.agent,
      target.permissionMode,
      record,
      context.deps.configuredPermissionMode
    )
    return await resolveHome(target.agent, record, mode, target.options?.model)
  } catch (error) {
    throw new QueuedSwitchFailure(switchLookupFailureCause(error))
  }
}

export async function failSwitch(
  ctx: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  record: AgentSessionRecord,
  submission: AgentJournalSubmission,
  toAgent: StructuredAgentId,
  cause?: AgentSessionAgentSwitchFailureCause
): Promise<'continue'> {
  const recovering = record.provider === toAgent
  if (recovering) {
    openCodeContinuationStartFailed()
  } else {
    await clearMatchingStagedTargetOnSwitchFailure(ctx, sessionId, record, toAgent)
  }
  const fence = record.lease.runtimeFence
  const agentName = tuiAgentDisplayName(record.provider) ?? providerDisplayName(record.provider)
  const words = agentSessionFailureWords(
    recovering
      ? agentSessionFailureFact('startFailed', { neverReachedAgent: true })
      : agentSessionFailureFact('agentSwitchFailed', {
          ...(cause ? { agentSwitch: { toAgent, cause } } : {}),
          neverReachedAgent: true
        }),
    { agentName, surface: 'rejection' }
  )
  const reportRefusal = () =>
    !recovering &&
    reportBotComposerSwitchRefusal(ctx.deps.onProviderSwitched, record, toAgent, {
      origin: submission.origin,
      exp: submission.targetSelection,
      cause
    })
  if (submission.queuedMessageId !== undefined) {
    await session.journal.resolveDispatch({
      clientMessageId: submission.clientMessageId,
      fence,
      state: 'rejected',
      ...words
    })
    reportRefusal()
    return 'continue'
  }
  const select = { only: { clientMessageId: submission.clientMessageId, fence: submission.fence } }
  const commit = await session.journal.write({
    kind: 'hold-unsent',
    fence,
    hold: { cause: 'chatClosed', select, returned: words }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hold-unsent returns the settled newest sequence or writer failure.
  const result = commit.value as JournalWriterSettled<number | null>
  if ('failure' in result) {
    throw restoreJournalSqlFailure(result.failure)
  }
  reportRefusal()
  return 'continue'
}

export async function isIndependentTargetlessTurn(
  ctx: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  submission: AgentJournalSubmission
): Promise<boolean> {
  const inRoom = isBotGroupMemberSession(sessionId)
  if (
    submission.targetSelection !== undefined ||
    submission.handedOverAt !== undefined ||
    submission.recovered === true ||
    submission.usageLimitContinuation !== undefined
  ) {
    return false
  }
  const body = await session.journal.reads.itemBody(
    agentJournalSubmissionKey(submission.clientMessageId)
  )
  if (body?.kind !== 'message' || body.command !== undefined || body.connectorClaim !== undefined) {
    return false
  }
  if (submission.origin === 'host' && submission.source === undefined) {
    if (body.origin !== undefined || !inRoom) {
      return body.origin !== undefined && body.origin !== 'restart-continuation'
    }
    // The queue sends a card on without its sender, which only the card still names.
    const card = submission.queuedMessageId
      ? await session.journal.queuedMessages.get(submission.queuedMessageId)
      : null
    return card !== null && queuedForSavedAgent(card)
  }
  // Mail stays with an agent that still owes work, which can wait on that very mail.
  return !(
    inRoom &&
    submission.source?.kind === 'agent' &&
    (await sessionProviderSwitchOwedWorkBlock(ctx, sessionId, session)) !== null
  )
}

export function refusalFor(
  ctx: ProviderSwitchHostContext,
  record: AgentSessionRecord,
  agent: StructuredAgentId
): AgentSessionAgentSwitchFailureCause | undefined {
  if (queuedPickApprovalRefusal(ctx.deps.agents, agent, record)) {
    return 'approvals'
  }
  return hostSupportsTargetAgent(ctx.deps, record, agent) ? undefined : 'unavailable'
}
