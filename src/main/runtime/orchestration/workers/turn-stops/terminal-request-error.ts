// The failure a terminal agent's turn ended on, worded as a chat worker's is.
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { claudeStopFailureFact } from '../../../../claude/structured/journal/claude-usage-limits'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit
} from '../../../../providers/accounts/automatic-switch-adapter'
import {
  detectCursorTerminalUsageLimit,
  type CursorTerminalScreen
} from '../../../terminal/recovery/cursor-terminal-usage-limit'
import { failureRequestError } from './chat-worker-error-words'
import { redactFailure } from './worker-turn-stop-wording'
import type { WorkerRequestError } from './worker-turn-stop-report'

export type TerminalAdapterLimitMatch = {
  provider: AutomaticSwitchProvider
  label: string
  limit: AutomaticSwitchTerminalLimit
}

type TerminalRequestErrorOptions = {
  adapterLimit?: TerminalAdapterLimitMatch | null
  reasonText?: string
  screen?: CursorTerminalScreen
  cursorRow?: AgentStatusIpcPayload
}

function cursorStopLimit(row: AgentStatusIpcPayload, options?: TerminalRequestErrorOptions) {
  if (row.agentType !== 'cursor' || options?.adapterLimit) {
    return null
  }
  const cursorRow = options?.cursorRow?.agentType === 'cursor' ? options.cursorRow : row
  return detectCursorTerminalUsageLimit(
    cursorRow,
    cursorRow.mainAgent?.stateStartedAt ?? row.mainAgent?.stateStartedAt ?? Date.now(),
    options?.screen
  )
}

/** The typed failure a terminal agent's turn ended on; null when it named none Orca words. */
export function terminalRequestError(
  row: AgentStatusIpcPayload,
  options?: TerminalRequestErrorOptions
): WorkerRequestError | null {
  const adapterLimit = options?.adapterLimit
  const cursorLimit = cursorStopLimit(row, options)
  // A time-only reset is read against when the turn stopped: a pane restored later keeps that day.
  const fact = adapterLimit
    ? agentSessionFailureFact('usageLimitReached', {
        ...(adapterLimit.limit.resetsAt !== undefined && {
          usageLimit: { resetsAt: adapterLimit.limit.resetsAt }
        }),
        detail: providerDiagnostic(row.mainAgent?.failure?.message ?? '', 'person')
      })
    : row.agentType === 'claude'
      ? claudeStopFailureFact(row.mainAgent?.failure, row.mainAgent?.stateStartedAt ?? Date.now())
      : cursorLimit
        ? agentSessionFailureFact('usageLimitReached', {
            usageLimit: cursorLimit.limit,
            detail: providerDiagnostic(cursorLimit.detail, 'person')
          })
        : null
  if (!fact) {
    return null
  }
  const provider = adapterLimit?.provider ?? (cursorLimit ? 'cursor' : 'claude')
  const words = agentSessionFailureWords(fact, {
    agentName: adapterLimit?.label ?? (cursorLimit ? 'Cursor' : 'Claude'),
    ...(provider === 'claude' || provider === 'codex' ? { provider } : {}),
    surface: 'row'
  })
  const error = failureRequestError(words.text, fact)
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
