// Resolving and refusing a queued agent switch: a pick fails its message; an owed switch only says why.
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
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { owedSwitchKeptOff } from '../host/structured-agent-session-owed-switch'
import {
  hostSupportsTargetAgent,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'
import {
  providerDisplayName,
  queuedPickApprovalRefusal,
  queuedPickPermissionMode
} from './structured-agent-session-provider-handoff'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import { owedSwitchNoticeId } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'

class QueuedSwitchFailure extends Error {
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
  target: StructuredAgentSessionTargetSelection,
  owed = false
): Promise<AgentSessionAccountHome | null> {
  const record = context.deps.store.getRecord(sessionId)
  if (!record || target.agent === record.provider) {
    return null
  }
  const installed = owed ? context.deps.owedSwitch?.installed : undefined
  if (
    !hostSupportsTargetAgent(context.deps, record, target.agent) ||
    (installed && !(await installed(target.agent, record)))
  ) {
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
      record.permissionMode
    )
    return await resolveHome(target.agent, record, mode)
  } catch (error) {
    throw new QueuedSwitchFailure(switchLookupFailureCause(error))
  }
}

export async function failSwitch(
  session: StructuredAgentSessionHostSession,
  record: AgentSessionRecord,
  submission: AgentJournalSubmission,
  toAgent: StructuredAgentId,
  cause?: AgentSessionAgentSwitchFailureCause
): Promise<'continue'> {
  const fence = record.lease.runtimeFence
  const agentName = tuiAgentDisplayName(record.provider) ?? providerDisplayName(record.provider)
  const words = agentSessionFailureWords(
    agentSessionFailureFact('agentSwitchFailed', {
      ...(cause ? { agentSwitch: { toAgent, cause } } : {}),
      neverReachedAgent: true
    }),
    { agentName, surface: 'rejection' }
  )
  if (submission.queuedMessageId !== undefined) {
    await session.journal.resolveDispatch({
      clientMessageId: submission.clientMessageId,
      fence,
      state: 'rejected',
      ...words
    })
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
  return 'continue'
}

const OWED_SWITCH_WAY_OUT: Record<AgentSessionAgentSwitchFailureCause, string> = {
  approvals:
    "can't ask before it acts and this chat asks for approval. Set this chat to Full access",
  noAccount: "isn't signed in. Sign in to it",
  unavailable: "isn't installed where this chat runs. Install it"
}

/** An owed switch that can't happen leaves the message on the current agent, with one line saying why. */
export async function keepOwedSwitchOff(
  ctx: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  record: AgentSessionRecord,
  toAgent: StructuredAgentId,
  cause?: AgentSessionAgentSwitchFailureCause
): Promise<'ready'> {
  ctx.deps.logger.warn('owed agent switch kept off', {
    scope: 'owed-agent-switch',
    sessionId,
    toAgent,
    cause
  })
  const name = (id: StructuredAgentId) => tuiAgentDisplayName(id) ?? providerDisplayName(id)
  // Keyed by the last switch: one line per switch, kept current if the reason changes.
  const identity = {
    provider: 'orca' as const,
    clientMessageId: owedSwitchNoticeId(record.providerSwitchedAtFence, toAgent)
  }
  const why = cause ? OWED_SWITCH_WAY_OUT[cause] : "couldn't start. Try again later"
  const text = `This chat stays on ${name(record.provider)}: ${name(toAgent)} ${why}, or change the agent in the bot's Settings.`
  await session.journal.appendItem(
    identity,
    { kind: 'status', tone: 'notice', presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION, text },
    { fence: record.lease.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  // The chip works out approvals from the permission mode itself, so Full access shows the switch.
  if (cause === 'approvals') {
    owedSwitchKeptOff.delete(session)
  } else {
    owedSwitchKeptOff.set(session, toAgent)
  }
  ctx.publish(sessionId, session.journal)
  return 'ready'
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
