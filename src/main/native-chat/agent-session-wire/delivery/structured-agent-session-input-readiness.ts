import { refuseLiveInput } from '../providers/structured-agent-session-dispatch-input'
import type {
  StructuredAgentSessionProviderChild,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionDeliveryLoopDeps } from './structured-agent-session-delivery-loop-deps'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import { structuredAgentSessionStartFailure } from '../startup/structured-agent-session-failure-text'
import { isBoundProviderChildExitedError } from '../startup/structured-agent-session-acquire-aborts'
import { structuredAgentSessionEndedChildFailure } from '../termination/structured-agent-session-ended-child-failure'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import { structuredAgentSessionCommandRunning } from '../operations/structured-agent-session-command-turn'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { orchestrationMailNotice } from '../../../../shared/agent-session/journal/agent-session-message-source'
import { agentSessionAccountHomesEqual } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { pendingPromptsAllUnanswerableHere } from '../../../../shared/agent-session/requests/prompts/agent-session-approval-subject'

/** A host-origin submission's original queued card ID, when automatic delivery claimed a card. */
export function hostQueuedCardId(
  submission: Pick<AgentJournalSubmission, 'origin' | 'queuedMessageId'>
): string | undefined {
  return submission.origin === 'host' ? submission.queuedMessageId : undefined
}

/** Follow a queued restart continuation across its generated submission ID. */
export function followRestartSelection(
  session: Pick<StructuredAgentSessionHostSession, 'restartSelection' | 'retryFence'>,
  submission: Pick<AgentJournalSubmission, 'clientMessageId' | 'origin' | 'queuedMessageId'>
): string | undefined {
  const cardId = hostQueuedCardId(submission)
  for (const held of [session.restartSelection, session.retryFence]) {
    if (held && cardId !== undefined && cardId === (held.cardId ?? held.messageId)) {
      held.cardId = cardId
      held.messageId = submission.clientMessageId
    }
  }
  return cardId
}

/** A settled restart send needs no account check and no journal read on the next restart. */
export function settleRestartSelection(
  session: Pick<StructuredAgentSessionHostSession, 'restartSelection' | 'retryFence'> | undefined,
  messageId: string
): void {
  if (session?.restartSelection?.messageId === messageId) {
    delete session.restartSelection
  }
  if (session?.retryFence?.messageId === messageId) {
    delete session.retryFence
  }
}

/** The account a restart retry's send must reach, once followed to its submission ID. */
export function restartRetryHome(
  session: Pick<StructuredAgentSessionHostSession, 'retryFence'> | undefined,
  messageId: string
) {
  return session?.retryFence?.messageId === messageId ? session.retryFence.home : undefined
}

/** Readiness refused this send before handover; its rejection is final. */
export async function rejectUnreadyInput(
  session: StructuredAgentSessionHostSession,
  clientMessageId: string,
  fence: number,
  outcome: NonNullable<StructuredAgentSessionInputNotAdmitted['outcome']>
): Promise<void> {
  await session.journal.resolveDispatch({ clientMessageId, fence, ...outcome })
  settleRestartSelection(session, clientMessageId)
}

/** Queue conversion and provider handoff use the same live child acceptance rule. */
export function structuredAgentSessionChildAcceptsInput(input: {
  child: StructuredAgentSessionProviderChild | null | undefined
  current: boolean
  stopping: boolean
  work: Pick<StructuredAgentSessionObservedWork, 'activeTurnId'> | null
}): boolean {
  return Boolean(
    input.current &&
    input.child?.phase === 'ready' &&
    !input.child.close &&
    !input.stopping &&
    !(input.work && structuredAgentSessionCommandRunning(input.work))
  )
}

/** A consumed automatic card still obeys live pauses until the provider owns its input. */
export async function structuredAutomaticMailWaits(
  journal: AgentSessionJournal,
  submission: AgentJournalSubmission,
  work: StructuredAgentSessionObservedWork | null
): Promise<boolean> {
  if (
    submission.origin !== 'host' ||
    submission.queuedMessageId === undefined ||
    (await journal.queuedMessages.get(submission.queuedMessageId))?.consumedAs !==
      submission.clientMessageId
  ) {
    return false
  }
  const body = await journal.reads.itemBody(agentJournalSubmissionKey(submission.clientMessageId))
  if (body?.kind !== 'message' || !orchestrationMailNotice(body.from)) {
    return false
  }
  return Boolean(
    (await journal.queuedMessages.failureHolds()) ||
    (work?.hasActionablePrompt() && !pendingPromptsAllUnanswerableHere(work.actionablePrompts()))
  )
}

/** Rechecked on the host lane before preparation and the synchronous provider enqueue. */
export async function assertStructuredAgentSessionInputReady(input: {
  deps: StructuredAgentSessionDeliveryLoopDeps
  sessionId: string
  session: StructuredAgentSessionHostSession
  binding: StructuredAgentSessionProviderChild
  next: AgentJournalSubmission & { liveTurnId?: string }
  disposed: boolean
  signal?: AbortSignal
}): Promise<void> {
  const { deps, sessionId, session, binding, next, disposed, signal } = input
  const work = await deps.currentWork(sessionId)
  if (next.liveTurnId !== undefined && work?.activeTurnId() !== next.liveTurnId) {
    refuseLiveInput()
  }
  const waits = await structuredAutomaticMailWaits(session.journal, next, work)
  const stopping = await deps.stopping(sessionId)
  const current = deps.sessions.get(sessionId) === session && session.child === binding
  if (
    signal?.aborted ||
    disposed ||
    deps.sessions.get(sessionId) !== session ||
    !structuredAgentSessionChildAcceptsInput({
      child: binding,
      current,
      stopping,
      work
    })
  ) {
    const ended = session.lastEndedChild
    const endedCause =
      ended && sameProviderChild(ended, binding)
        ? structuredAgentSessionEndedChildFailure(ended)
        : null
    const cause =
      endedCause ??
      (isBoundProviderChildExitedError(signal?.reason)
        ? { failure: signal.reason.failure ?? agentSessionFailureFact('providerExited') }
        : { failure: agentSessionFailureFact('cancelled') })
    const words = structuredAgentSessionStartFailure(
      cause,
      await deps.failureTextContext(sessionId)
    )
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...words,
      rejection: { ...words.rejection, neverReachedAgent: true }
    })
  }
  const retryHome = restartRetryHome(session, next.clientMessageId)
  const selection = session.restartSelection
  if (
    // A child reporting no launch account (a kept one never recorded) does not prove the retry's.
    (retryHome &&
      (!binding.accountHome || !agentSessionAccountHomesEqual(binding.accountHome, retryHome))) ||
    (selection?.messageId === next.clientMessageId &&
      !selection.current(
        binding.accountTarget ?? binding.accountKey,
        deps.record(sessionId)?.launchedAccount?.accountId === 'auth:gemini-api-key'
      ))
  ) {
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('accountSwitchInProgress', { neverReachedAgent: true }),
        { surface: 'rejection' }
      )
    })
  }
  if (waits) {
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('notDelivered', { neverReachedAgent: true }),
        { surface: 'rejection' }
      )
    })
  }
}
