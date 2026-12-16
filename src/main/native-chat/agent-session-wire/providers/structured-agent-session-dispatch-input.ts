import { StructuredAgentSessionInputNotAdmitted } from '../delivery/structured-agent-session-input-admission'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionAdmitFreshInput } from '../delivery/structured-agent-session-input-admission'

/** What Orca put ahead of the person's own message: whole leading blocks, or the leading
 *  characters of the one text block their words were merged into. */
export type AgentSessionPrependedContext = { blocks: number } | { textChars: number }

export type StructuredAgentSessionDispatchInput = {
  /** A live batch may only be delivered to this turn. */
  liveTurnId?: string
  sessionId: string
  clientMessageId: string
  body: AgentJournalMessageItem
  /** Orca's context at the head of `body`, so the adapter can tell it from the person's words. */
  prependedContext?: AgentSessionPrependedContext
  /** Apply immutable submission choices only to this dispatch. */
  executionOptions?: AgentSessionExecutionOptions
  /** Abort only before provider write, preserving the original signal reason so the host knows it was unwritten. */
  signal?: AbortSignal
  fence: number
  /** Preserve submission time as the opened turn’s requestedAt. */
  requestedAt?: number
  beforeDispatch?: () => Promise<void>
  /** Whether the host still owns this exact child after asynchronous preparation. */
  isCurrent?: () => boolean
  admitFreshInput?: StructuredAgentSessionAdmitFreshInput
  /** Mark preparation before choices mutate the provider. */
  onInputPreparation?: () => void
  /** Checkpoint between choice application and execution-evidence capture. */
  onExecutionSnapshot?: () => void
}

export function liveInputNotDelivered() {
  return {
    state: 'rejected' as const,
    ...agentSessionFailureWords(
      agentSessionFailureFact('notDelivered', { neverReachedAgent: true }),
      { surface: 'rejection' }
    )
  }
}

export function refuseLiveInput(): never {
  throw new StructuredAgentSessionInputNotAdmitted(liveInputNotDelivered())
}

export function assertLiveInputTurn(
  expected: string | undefined,
  active: string | null | undefined
) {
  if (expected !== undefined && expected !== active) {
    refuseLiveInput()
  }
}
