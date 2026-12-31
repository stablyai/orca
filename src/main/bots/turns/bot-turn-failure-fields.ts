import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import {
  automationRunFailure,
  type AutomationRunExtraFailureCode,
  type AutomationRunFailureCodeFields
} from '#shared/automations/history/automation-run-failure-copy'
import {
  isSubmissionRejectionKind,
  readAgentSessionFailureFact,
  type AgentSessionFailureKind
} from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionRefusalReference } from '#shared/agent-session/failures/agent-session-wire-refusals'
import {
  classifyDispatchRejection,
  refusalIsTransientStartFailure,
  wireRefusalIsTransientStartFailure,
  type DispatchRejectionCategory
} from '#shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { BotTurnEnd } from '../runs/bot-run-turn-watch'

const FAILURE_KIND_CODE_ENTRIES: readonly (readonly [
  AgentSessionFailureKind,
  AutomationRunExtraFailureCode
])[] = [
  ['notSignedIn', 'agentAuthFailed'],
  ['antigravityAuthUnreachable', 'agentAuthFailed'],
  ['usageLimitReached', 'agentUsageLimit'],
  ['contextFull', 'agentContextOrModel'],
  ['historyTooLarge', 'agentContextOrModel'],
  ['modelUnavailable', 'agentContextOrModel'],
  ['modelNotSelected', 'agentContextOrModel'],
  ['cliMissing', 'agentInstallOrConfig'],
  ['launchFolderMissing', 'agentInstallOrConfig'],
  ['agentCommandNotRunnable', 'agentInstallOrConfig'],
  ['runtimeNotInstalled', 'agentInstallOrConfig'],
  ['autoPermissionUnavailable', 'agentInstallOrConfig'],
  ['fullAccessAsRoot', 'agentInstallOrConfig'],
  ['botToolsNeedStatusHooks', 'agentInstallOrConfig'],
  ['botToolsGatewayOutdated', 'agentInstallOrConfig'],
  ['managedAccountEnvOverride', 'agentInstallOrConfig'],
  ['managedAccountUnsupported', 'agentInstallOrConfig'],
  ['historyInOtherAccount', 'agentInstallOrConfig'],
  ['claudeAccountFolderMissing', 'agentInstallOrConfig'],
  ['claudeAccountSetupFailed', 'agentInstallOrConfig'],
  ['codexSystemHomeMissing', 'agentInstallOrConfig'],
  ['claudeEffortInvalid', 'agentInstallOrConfig'],
  ['permissionCheckUnavailable', 'agentInstallOrConfig'],
  ['hostDiskFull', 'hostDiskFull'],
  ['hostFault', 'hostFault'],
  ['providerRejected', 'providerUnavailable'],
  ['providerUnavailable', 'providerUnavailable'],
  ['providerSafetyStopped', 'providerUnavailable'],
  ['providerResponseFailed', 'providerError'],
  ['compactionFailed', 'providerError'],
  ['compactionUnconfirmed', 'providerError']
]

const FAILURE_KIND_CODES: ReadonlyMap<string, AutomationRunExtraFailureCode> = new Map(
  FAILURE_KIND_CODE_ENTRIES
)

const DISPATCH_REJECTION_CATEGORY_CODES: Record<
  DispatchRejectionCategory,
  AutomationRunExtraFailureCode
> = {
  withdrawn: 'sendWithdrawn',
  undelivered: 'sendUndelivered',
  startFailed: 'sendStartFailed',
  content: 'sendRejectedContent',
  transport: 'sendTransportFailed'
}

/** Fixed reason code for a refused or rejected submission, falling back to plain `sendRefused`. */
export function refusedSendFailureCode(
  rejection: unknown,
  reason: string | null = null
): AutomationRunExtraFailureCode {
  const fact = readAgentSessionFailureFact(rejection)
  if (fact) {
    const mapped = FAILURE_KIND_CODES.get(fact.kind)
    if (mapped) {
      return mapped
    }
  }
  if (rejection === undefined && !reason) {
    return 'sendRefused'
  }
  const classified = classifyDispatchRejection({ reason, rejection })
  if (classified.kind !== undefined || (typeof rejection === 'object' && rejection !== null)) {
    return DISPATCH_REJECTION_CATEGORY_CODES[classified.category]
  }
  return 'sendRefused'
}

/** Fixed reason code for a wire refusal on a bot or chat session operation. */
export function wireRefusalFailureCode(
  refusal: AgentSessionRefusalReference
): AutomationRunExtraFailureCode {
  if (refusal.code === 'agent_session_operation_invalid') {
    const reason = refusal.details?.reason
    if (reason) {
      const mapped =
        FAILURE_KIND_CODES.get(reason) ??
        (isSubmissionRejectionKind(reason)
          ? DISPATCH_REJECTION_CATEGORY_CODES[
              classifyDispatchRejection({ reason: null, rejection: { kind: reason } }).category
            ]
          : undefined)
      if (mapped) {
        return mapped
      }
      if (reason === 'attachFailed') {
        return 'sendStartFailed'
      }
      if (reason === 'journalWriteFailed') {
        return 'hostFault'
      }
      if (reason === 'queueTooLarge') {
        return 'sendTransportFailed'
      }
      if (reason === 'attachmentExpired' || reason === 'requestMalformed') {
        return 'sendRejectedContent'
      }
    }
    return 'sendRefused'
  }
  if (refusal.code === 'agent_session_journal_unreadable') {
    return refusal.details?.reason === 'journalStorageFull' ? 'hostDiskFull' : 'hostFault'
  }
  if (refusal.code === 'structured_agent_session_unsupported') {
    return 'agentInstallOrConfig'
  }
  if (refusal.code === 'agent_session_operation_capacity') {
    return 'sendTransportFailed'
  }
  if (refusal.code === 'agent_session_owner_restart_failed') {
    return 'sendStartFailed'
  }
  if (wireRefusalIsTransientStartFailure(refusal)) {
    return 'transientStartFailure'
  }
  if (refusal.code === 'agent_session_operation_expired') {
    return 'chatStartExpired'
  }
  return 'sendRefused'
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
  return (
    (ended.failureKind && FAILURE_KIND_CODES.get(ended.failureKind)) ||
    (ended.rawProviderError ? 'providerError' : 'botTurnFailed')
  )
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
          agent: tuiAgentDisplayName(agent) ?? 'Agent'
        })
      : { errorCode: botTurnFailureCode(ended) }),
    ...botTurnStartFailureFlags(ended)
  }
}

/** Pre-start failure flags for a bot turn end rejected before any turn opened. */
export function botTurnStartFailureFlags(
  ended: Extract<BotTurnEnd, { outcome: AgentJournalTurnOutcome }>
): { notStarted?: true; retryableStartFailure?: true } {
  if (ended.refused !== true && ended.refusal === undefined) {
    return {}
  }
  return {
    notStarted: true,
    ...(refusalIsTransientStartFailure(ended.refusal)
      ? { retryableStartFailure: true as const }
      : {})
  }
}
