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
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  restoreJournalSqlFailure,
  type JournalWriterSettled
} from '../../agent-session-journal/journal-sql-failure'
import { clearMatchingStagedTargetOnSwitchFailure } from './structured-agent-session-target-selection'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  hostSupportsTargetAgent,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'
import * as ps from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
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
  if (!record || target.agent === record.provider) {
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
    return await resolveHome(target.agent, record, mode)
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
  await clearMatchingStagedTargetOnSwitchFailure(ctx, sessionId, record, toAgent)
  const fence = record.lease.runtimeFence
  const agentName = tuiAgentDisplayName(record.provider) ?? providerDisplayName(record.provider)
  const words = agentSessionFailureWords(
    agentSessionFailureFact('agentSwitchFailed', {
      ...(cause ? { agentSwitch: { toAgent, cause } } : {}),
      neverReachedAgent: true
    }),
    { agentName, surface: 'rejection' }
  )
  const reportExplicitBotRefusal = () => {
    const explicit = submission.targetSelection
    const meta = ps.isStructuredAgentSessionTargetSelection(explicit) ? explicit : undefined
    if (explicit !== undefined && !ps.isExternalStagedTarget(meta)) {
      const st = record.stagedTargetSelection
      const stBy =
        st && !ps.isExternalStagedTarget(st) && st.agent === toAgent ? st.changedBy : undefined
      reportBotComposerSwitchRefusal(ctx.deps.isBotHome, record, meta?.changedBy ?? stBy, cause)
    }
  }
  if (submission.queuedMessageId !== undefined) {
    await session.journal.resolveDispatch({
      clientMessageId: submission.clientMessageId,
      fence,
      state: 'rejected',
      ...words
    })
    reportExplicitBotRefusal()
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
  reportExplicitBotRefusal()
  return 'continue'
}

export async function isIndependentTargetlessTurn(
  session: StructuredAgentSessionHostSession,
  submission: AgentJournalSubmission
): Promise<boolean> {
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
    return body.origin !== undefined && body.origin !== 'restart-continuation'
  }
  return true
}

export function refusalFor(
  ctx: ProviderSwitchHostContext,
  record: AgentSessionRecord,
  agent: StructuredAgentId
): AgentSessionAgentSwitchFailureCause | undefined {
  if (queuedPickApprovalRefusal(agent, record)) {
    return 'approvals'
  }
  return hostSupportsTargetAgent(ctx.deps, record, agent) ? undefined : 'unavailable'
}
