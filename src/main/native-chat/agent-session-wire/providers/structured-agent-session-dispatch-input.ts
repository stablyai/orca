import { StructuredAgentSessionInputNotAdmitted } from '../delivery/structured-agent-session-input-admission'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { AgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionAdmitFreshInput } from '../delivery/structured-agent-session-input-admission'

/** What Orca put ahead of the person's own message: whole leading blocks, or the leading
 *  characters of the one text block their words were merged into. */
export type AgentSessionPrependedContext = { blocks: number } | { textChars: number }

export type StructuredAgentSessionDispatchInput = {
  /** A live batch may only be delivered to this turn. */
  liveTurnId?: string
  /** The person pressed Send now on a queued message, so it may cut in on the agent's text. */
  sentNow?: true
  /** Orca released this queued card by itself; absent, a person or another caller sent it now. */
  automaticRelease?: true
  /** Proven that nobody outside the chat waits for the result of a turn this opens. */
  unwatched?: true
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
  /** Mark a model command as it is written; preparation alone may end without a write. */
  onModelCommandAdmitted?: () => void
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

export const MAX_INPUT_PREPARATION_PASSES = 8

export function refuseUnstableInput(): never {
  throw new StructuredAgentSessionInputNotAdmitted({ ...liveInputNotDelivered(), returnCard: true })
}

export function refuseLiveInput(): never {
  throw new StructuredAgentSessionInputNotAdmitted(liveInputNotDelivered())
}

// Never stored: every journal open returns an unhanded queued send to its cards.
const liveBatchTurns = new WeakMap<AgentSessionJournal, Map<string, string>>()

export function bindLiveBatchTurn(
  journal: AgentSessionJournal,
  id: string,
  turnId?: string,
  replace = false
) {
  if (turnId === undefined) {
    if (replace) {
      liveBatchTurns.delete(journal)
    }
    return
  }
  const bound = replace ? new Map<string, string>() : (liveBatchTurns.get(journal) ?? new Map())
  liveBatchTurns.set(journal, bound.set(id, turnId))
}

export function unbindLiveBatchTurn(journal: AgentSessionJournal, id: string) {
  const bound = liveBatchTurns.get(journal)
  bound?.delete(id)
  if (bound?.size === 0) {
    liveBatchTurns.delete(journal)
  }
}

export function hasLiveBatchTurn(journal: AgentSessionJournal, id: string): boolean {
  return liveBatchTurns.get(journal)?.has(id) ?? false
}

const pickedSteers = new WeakMap<AgentSessionJournal, Set<string>>()

/** A card picked to steer joins the running turn on that turn's settings; with none it opens its own. */
export function markPickedSteer(journal: AgentSessionJournal, id: string) {
  pickedSteers.set(journal, (pickedSteers.get(journal) ?? new Set()).add(id))
}

export function isPickedSteer(journal: AgentSessionJournal, id: string): boolean {
  return pickedSteers.get(journal)?.has(id) ?? false
}

const sentNowSends = new WeakMap<AgentSessionJournal, Set<string>>()

export function markSentNow(journal: AgentSessionJournal, id: string) {
  sentNowSends.set(journal, (sentNowSends.get(journal) ?? new Set()).add(id))
}

const automaticReleases = new WeakMap<AgentSessionJournal, Set<string>>()

export function markAutomaticRelease(journal: AgentSessionJournal, id: string) {
  automaticReleases.set(journal, (automaticReleases.get(journal) ?? new Set()).add(id))
}

export type HandoverRelease = Pick<
  StructuredAgentSessionDispatchInput,
  'liveTurnId' | 'sentNow' | 'automaticRelease'
>

/** A live batch keeps its turn until its handover starts or it is rejected; a throw keeps it queued. */
export async function withLiveBatchTurn<T, S extends { clientMessageId: string }>(
  journal: AgentSessionJournal,
  submission: S,
  run: (submission: S & HandoverRelease) => Promise<T>
): Promise<T> {
  const liveTurnId = liveBatchTurns.get(journal)?.get(submission.clientMessageId)
  const sentNow =
    liveTurnId !== undefined || sentNowSends.get(journal)?.has(submission.clientMessageId)
  const automatic = automaticReleases.get(journal)?.has(submission.clientMessageId)
  const result = await run({
    ...submission,
    ...(liveTurnId === undefined ? {} : { liveTurnId }),
    ...(sentNow ? { sentNow } : {}),
    ...(automatic ? { automaticRelease: true as const } : {})
  })
  unbindLiveBatchTurn(journal, submission.clientMessageId)
  pickedSteers.get(journal)?.delete(submission.clientMessageId)
  automaticReleases.get(journal)?.delete(submission.clientMessageId)
  sentNowSends.get(journal)?.delete(submission.clientMessageId)
  return result
}

export function assertLiveInputTurn(
  expected: string | undefined,
  active: string | null | undefined
) {
  if (expected !== undefined && expected !== active) {
    refuseLiveInput()
  }
}
