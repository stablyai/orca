import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import {
  automationRunFailure,
  type AutomationRunExtraFailureCode,
  type AutomationRunFailureCodeFields
} from '#shared/automations/history/automation-run-failure-copy'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionRefusalReference } from '#shared/agent-session/failures/agent-session-wire-refusals'
import {
  classifyDispatchRejection,
  refusalIsTransientStartFailure,
  wireRefusalIsTransientStartFailure,
  type DispatchRejectionCategory
} from '#shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { TurnFailureCause } from '#shared/agent-session/requests/structured-agent-session-turn-failure'
import type { BotTurnEnd } from '../runs/bot-run-turn-watch'

/** Kinds left out say only that a turn or send failed, not why. */
const FAILURE_CAUSE_CODES: Partial<Record<TurnFailureCause, AutomationRunExtraFailureCode>> = {
  notSignedIn: 'agentAuthFailed',
  usageLimitReached: 'agentUsageLimit',
  contextFull: 'agentContextOrModel',
  historyTooLarge: 'agentContextOrModel',
  modelUnavailable: 'agentContextOrModel',
  modelNotSelected: 'agentContextOrModel',
  cliMissing: 'agentInstallOrConfig',
  launchFolderMissing: 'agentInstallOrConfig',
  agentCommandNotRunnable: 'agentInstallOrConfig',
  runtimeNotInstalled: 'agentInstallOrConfig',
  autoPermissionUnavailable: 'agentInstallOrConfig',
  fullAccessAsRoot: 'agentInstallOrConfig',
  botToolsNeedStatusHooks: 'agentInstallOrConfig',
  botToolsGatewayOutdated: 'agentInstallOrConfig',
  managedAccountEnvOverride: 'agentInstallOrConfig',
  managedAccountUnsupported: 'agentInstallOrConfig',
  historyInOtherAccount: 'agentInstallOrConfig',
  claudeAccountFolderMissing: 'agentInstallOrConfig',
  claudeAccountSetupFailed: 'agentInstallOrConfig',
  codexSystemHomeMissing: 'agentInstallOrConfig',
  claudeEffortInvalid: 'agentInstallOrConfig',
  hostDiskFull: 'hostDiskFull',
  hostFault: 'hostFault',
  antigravityAuthUnreachable: 'providerUnavailable',
  providerUnavailable: 'providerUnavailable',
  providerRejected: 'providerRejected',
  providerSafetyStopped: 'providerSafetyStopped',
  providerResponseFailed: 'providerError',
  rawProviderError: 'providerError'
}

/** Undefined when the cause says only that the turn failed. */
export function turnFailureCauseCode(
  cause: TurnFailureCause | undefined
): AutomationRunExtraFailureCode | undefined {
  return cause && FAILURE_CAUSE_CODES[cause]
}

const REJECTION_CATEGORY_CODES: Record<DispatchRejectionCategory, AutomationRunExtraFailureCode> = {
  withdrawn: 'sendWithdrawn',
  undelivered: 'sendUndelivered',
  startFailed: 'sendStartFailed',
  content: 'sendRejectedContent',
  transport: 'sendTransportFailed'
}

/** The code of a refused send; plain `sendRefused` when nothing typed says why. */
export function refusedSendFailureCode(
  rejection: unknown,
  reason: string | null = null
): AutomationRunExtraFailureCode {
  const cause = readAgentSessionFailureFact(rejection)?.kind
  const { category, kind } = classifyDispatchRejection({ reason, rejection })
  return (
    (cause && FAILURE_CAUSE_CODES[cause]) ??
    (kind ? REJECTION_CATEGORY_CODES[category] : 'sendRefused')
  )
}

/** Wire refusal codes and reasons that are not failure kinds. */
const WIRE_REFUSAL_CODES: ReadonlyMap<string, AutomationRunExtraFailureCode> = new Map([
  ['attachFailed', 'sendStartFailed'],
  ['journalWriteFailed', 'hostFault'],
  ['journalStorageFull', 'hostDiskFull'],
  ['agent_session_journal_unreadable', 'hostFault'],
  ['agent_session_owner_restart_failed', 'sendStartFailed'],
  ['agent_session_operation_expired', 'chatStartExpired'],
  // The first send may have landed; only its answer is lost.
  ['agent_session_operation_unknown', 'chatPromptUnconfirmed']
])

export function wireRefusalFailureCode(
  refusal: AgentSessionRefusalReference
): AutomationRunExtraFailureCode {
  const reason = refusal.details?.reason
  return (
    WIRE_REFUSAL_CODES.get(reason ?? '') ??
    WIRE_REFUSAL_CODES.get(refusal.code) ??
    (wireRefusalIsTransientStartFailure(refusal)
      ? 'transientStartFailure'
      : refusedSendFailureCode({ kind: reason }))
  )
}

function botTurnFailureCode(
  ended: Extract<BotTurnEnd, { outcome: AgentJournalTurnOutcome }>
): AutomationRunExtraFailureCode {
  if (ended.refused === true || ended.refusal !== undefined) {
    return refusedSendFailureCode(ended.refusal)
  }
  if (ended.outcome === 'cancellation') {
    return 'botTurnCancelled'
  }
  if (ended.outcome === 'superseded') {
    return 'botTurnSuperseded'
  }
  return turnFailureCauseCode(ended.failureCause) ?? 'botTurnFailed'
}

/** How a run's failed turn ended beyond its outcome: cut before it recorded one, or refused before it opened. */
export function botTurnFailureFields(
  ended: Extract<BotTurnEnd, { outcome: AgentJournalTurnOutcome }>,
  agent: string
): { error?: string } & AutomationRunFailureCodeFields &
  ReturnType<typeof botTurnStartFailureFlags> {
  return {
    ...(ended.interrupted
      ? automationRunFailure('agentInterruptedOpenChat', {
          agent: formatAgentTypeLabel(agent)
        })
      : { errorCode: botTurnFailureCode(ended) }),
    ...botTurnStartFailureFlags(ended)
  }
}

/** Pre-start failure flags for a bot turn end rejected before any turn opened. */
export function botTurnStartFailureFlags(
  ended: Extract<BotTurnEnd, { outcome: AgentJournalTurnOutcome }>
): { notStarted?: true; retryableStartFailure?: true } {
  if (
    ended.followedFallback ||
    ended.followedLimit ||
    (ended.refused !== true && ended.refusal === undefined)
  ) {
    return {}
  }
  return {
    notStarted: true,
    ...(refusalIsTransientStartFailure(ended.refusal)
      ? { retryableStartFailure: true as const }
      : {})
  }
}
