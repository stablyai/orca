import type {
  AgentSessionMutationEnvelope,
  AgentSessionSendResult
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { parseAgentSessionOperationTimestamp } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  agentSessionFingerprintConflict,
  computeAgentSessionPayloadFingerprint,
  refuseUnlessWriterAdmitted
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { commandReceiptScope } from '../../agent-session-journal/writing/command-receipt-schema'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { readContextStructuredAgentSessionTurn } from '../observations/structured-agent-session-read-work'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { MutationPlan } from './structured-agent-session-mutation-plans'
import {
  queuedPickApprovalRefusal,
  queuedPickPermissionMode
} from './structured-agent-session-provider-handoff'
import { hostSupportsTargetAgent } from './structured-agent-session-provider-switch-commit'
import { structuredAgentSessionSendBlock } from './structured-agent-session-send-preparation'
import type { AgentSessionTurnContext, TurnOutcome } from './structured-agent-session-turns'

type SwitchDeps = Pick<
  StructuredAgentSessionHostDeps,
  'store' | 'agents' | 'adapter' | 'resolveSwitchAccountHome' | 'isProviderSwitchReleased'
>
type PreflightPlan = Pick<
  MutationPlan<unknown>,
  'method' | 'fields' | 'operationIdScope' | 'conversationWrite'
>

const MAX_RETRIED_HOMES = 64
const retriedHomes = new Map<string, AgentSessionAccountHome>()
const retryKey = (sessionId: string, messageId: string) => `${sessionId}\0${messageId}`

export function rememberRetriedCardAccountHome(
  s: string,
  m: string,
  home: AgentSessionAccountHome
) {
  const key = retryKey(s, m)
  retriedHomes.delete(key)
  retriedHomes.set(key, home)
  while (retriedHomes.size > MAX_RETRIED_HOMES) {
    retriedHomes.delete(retriedHomes.keys().next().value!)
  }
}

export const peekRetriedCardAccountHome = (s: string, m: string) => retriedHomes.get(retryKey(s, m))
export const deleteRetriedCardAccountHome = (s: string, m: string) => {
  retriedHomes.delete(retryKey(s, m))
}
export function clearSessionRetriedCardAccountHomes(sessionId: string): void {
  const prefix = `${sessionId}\0`
  for (const key of retriedHomes.keys()) {
    if (key.startsWith(prefix)) {
      retriedHomes.delete(key)
    }
  }
}

/** Zero-write preflight: skip off-lane lookups/reads for disabled, invalid, blocked, or replayed mutations. */
async function eligibleRecord(
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'isProviderSwitchReleased'>,
  callerKey: string,
  env: AgentSessionMutationEnvelope,
  plan: PreflightPlan
): Promise<AgentSessionRecord | null> {
  if (
    !(deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()) ||
    parseAgentSessionOperationTimestamp(env.clientOperationId) === null ||
    deps.store.selectWritableRecord(env.sessionId).kind === 'missing'
  ) {
    return null
  }
  const record = deps.store.getRecord(env.sessionId)
  const fp = computeAgentSessionPayloadFingerprint({
    method: plan.method,
    sessionId: env.sessionId,
    fields: plan.fields
  })
  if (
    !record ||
    structuredAgentSessionSendBlock(record) ||
    agentSessionFingerprintConflict(env, fp) ||
    (!plan.conversationWrite && refuseUnlessWriterAdmitted(record.lease))
  ) {
    return null
  }
  try {
    const scope = commandReceiptScope(callerKey, plan.operationIdScope)
    const read = await deps.store.readCommandReceipt(scope, env.clientOperationId)
    return read.verdict === 'absent' ? record : null
  } catch {
    return null
  }
}

async function resolveHome(
  deps: Pick<StructuredAgentSessionHostDeps, 'agents' | 'adapter' | 'resolveSwitchAccountHome'>,
  record: AgentSessionRecord,
  target: StructuredAgentSessionTargetSelection
): Promise<AgentSessionAccountHome | undefined> {
  if (target.agent === record.provider) {
    return record.accountHome
  }
  if (
    !deps.resolveSwitchAccountHome ||
    queuedPickApprovalRefusal(target.agent, record) ||
    !hostSupportsTargetAgent(deps, record, target.agent)
  ) {
    return undefined
  }
  try {
    const mode = queuedPickPermissionMode(
      target.agent,
      target.permissionMode,
      record.permissionMode
    )
    return await deps.resolveSwitchAccountHome(target.agent, record, mode)
  } catch {
    return undefined
  }
}

export async function resolveSwitchAccountForSend(
  deps: SwitchDeps,
  callerKey: string,
  input: {
    envelope: AgentSessionMutationEnvelope
    targetSelection?: StructuredAgentSessionTargetSelection
  },
  plan: PreflightPlan
): Promise<AgentSessionAccountHome | undefined> {
  const target = input.targetSelection
  if (!target || target.accountHome) {
    return target?.accountHome
  }
  const record = await eligibleRecord(deps, callerKey, input.envelope, plan)
  return record ? resolveHome(deps, record, target) : undefined
}

export async function resolveRetryHome(
  ctx: Pick<StructuredAgentSessionMutationContext, 'deps' | 'sessions' | 'conversation'>,
  callerKey: string,
  params: { envelope: AgentSessionMutationEnvelope; messageId: string },
  plan: PreflightPlan
): Promise<AgentSessionAccountHome | undefined> {
  const record = await eligibleRecord(ctx.deps, callerKey, params.envelope, plan)
  if (!record) {
    return undefined
  }
  const session =
    ctx.sessions.get(params.envelope.sessionId) ??
    (await ctx.conversation(params.envelope.sessionId).catch(() => undefined))
  const row = await Promise.resolve(session?.journal.queuedMessages.get(params.messageId))
  const target =
    row && row.state !== 'dispatched' && row.state !== 'withdrawn' ? row.targetSelection : undefined
  return target && !target.accountHome ? resolveHome(ctx.deps, record, target) : undefined
}

export function queuedSubmissionTargetField(
  deps: Pick<StructuredAgentSessionHostDeps, 'isProviderSwitchReleased'>,
  record: AgentSessionRecord | null,
  row: { targetSelection?: StructuredAgentSessionTargetSelection },
  retriedHome: AgentSessionAccountHome | undefined
): { targetSelection: StructuredAgentSessionTargetSelection } | undefined {
  const target = row.targetSelection
  if (!target || !(deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased())) {
    return undefined
  }
  const home =
    target.accountHome ??
    (record && target.agent === record.provider ? record.accountHome : retriedHome)
  return { targetSelection: home ? { ...target, accountHome: home } : target }
}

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

/** Tells the host's listener once when a queued card is actually handed to the child. */
export function createQueuedAdmissionNotifier(
  ctx: {
    onMessageAdmitted?: StructuredAgentSessionHostDeps['onMessageAdmitted']
    record?: () => AgentSessionRecord | null
  },
  sub: { queuedMessageId?: string; usageLimitContinuation?: unknown; clientMessageId: string },
  body: AgentJournalMessageItem,
  initialJoins: boolean
): { resetTurn: () => void; notify: (ready: boolean) => void } {
  let joinsRunningTurn = initialJoins
  let notified = false
  return {
    resetTurn: () => {
      joinsRunningTurn = false
    },
    notify: (ready) => {
      const rec =
        !ready ||
        notified ||
        sub.queuedMessageId === undefined ||
        sub.usageLimitContinuation !== undefined
          ? null
          : ctx.record?.()
      if (!rec) {
        return
      }
      notified = true
      ctx.onMessageAdmitted?.({
        sessionId: rec.sessionId,
        workspaceId: rec.location.workspaceId,
        clientMessageId: sub.clientMessageId,
        body,
        joinsRunningTurn
      })
    }
  }
}

/** Tells the host's listener of a message a send handed over. The handover tells a queued one when
 *  it hands it over; a recovery send brings no new message. */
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
