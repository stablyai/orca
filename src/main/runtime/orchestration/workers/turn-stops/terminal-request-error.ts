// The failure a terminal agent's turn ended on, worded as a chat worker's is.
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { claudeStopFailureAuthKind } from '../../../../claude/structured/journal/claude-auth-error-classification'
import { claudeStopFailureFact } from '../../../../claude/structured/journal/claude-usage-limits'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit
} from '../../../../providers/accounts/automatic-switch-adapter'
import { failureRequestError } from './chat-worker-error-words'
import { redactFailure } from './worker-turn-stop-wording'
import type { WorkerRequestError } from './worker-turn-stop-report'

export type TerminalAdapterLimitMatch = {
  provider: AutomaticSwitchProvider
  label: string
  limit: AutomaticSwitchTerminalLimit
}

/** The typed failure a terminal agent's turn ended on; null when it named none Orca words. */
export function terminalRequestError(
  row: AgentStatusIpcPayload,
  options?: { adapterLimit?: TerminalAdapterLimitMatch | null; reasonText?: string }
): WorkerRequestError | null {
  const adapterLimit = options?.adapterLimit
  const claude = !adapterLimit && row.agentType === 'claude'
  const denied =
    claude && claudeStopFailureAuthKind(row.mainAgent?.failure) === 'conversationDenied'
  // A time-only reset is read against when the turn stopped: a pane restored later keeps that day.
  const fact = adapterLimit
    ? agentSessionFailureFact('usageLimitReached', {
        ...(adapterLimit.limit.resetsAt !== undefined && {
          usageLimit: { resetsAt: adapterLimit.limit.resetsAt }
        }),
        detail: providerDiagnostic(row.mainAgent?.failure?.message ?? '', 'person')
      })
    : denied
      ? agentSessionFailureFact('providerResponseFailed')
      : row.agentType === 'claude'
        ? claudeStopFailureFact(row.mainAgent?.failure, row.mainAgent?.stateStartedAt ?? Date.now())
        : null
  if (!fact) {
    return null
  }
  const provider = adapterLimit?.provider ?? 'claude'
  const words = agentSessionFailureWords(fact, {
    agentName: adapterLimit?.label ?? 'Claude',
    ...(provider === 'claude' || provider === 'codex' ? { provider } : {}),
    surface: 'row'
  })
  const summary = denied ? 'Claude refused this conversation on this account.' : words.text
  const error = failureRequestError(summary, fact)
  const text = `${redactFailure(error.text)}${options?.reasonText ? ` ${options.reasonText}` : ''}`
  const detail = error.detail && redactFailure(error.detail)
  const resetsAt = fact.kind === 'usageLimitReached' ? fact.usageLimit?.resetsAt : undefined
  return {
    text,
    ...(detail ? { detail } : {}),
    kind: fact.kind,
    heldByWaits: true,
    ...(resetsAt !== undefined ? { usageLimit: { resetsAt } } : {}),
    facts: {
      stopReason: 'errored',
      agent: row.agentType ?? 'claude',
      turnOutcome: 'failure',
      failureKind: fact.kind,
      error: text,
      ...(detail ? { detail } : {}),
      ...(resetsAt !== undefined ? { resetsAt: new Date(resetsAt).toISOString() } : {})
    }
  }
}
