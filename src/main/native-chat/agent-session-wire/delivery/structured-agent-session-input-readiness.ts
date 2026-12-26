import {
  staleUsageLimitRefusal,
  staleUsageLimitRejection
} from '../recovery/structured-agent-session-usage-limit-target'
import { isUnsettledQueuedMessage } from '../../agent-session-journal/queued-messages/queued-message-table'
import type { JournalWriterPublication } from '../../agent-session-journal/writing/journal-writer-changes'
import { replayAccountIdentityCurrent } from '../startup/structured-agent-session-replay-identity'
import { sendReplayAccount } from '../startup/structured-agent-session-send-account'
import { agentSessionAccountHomesEqual } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { refuseLiveInput } from '../providers/structured-agent-session-dispatch-input'
import type {
  StructuredAgentSessionProviderChild,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionDeliveryLoopDeps } from './structured-agent-session-delivery-loop-deps'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import {
  structuredAgentSessionStartFailure,
  structuredAgentSessionStartFailureFact,
  type StructuredAgentSessionStartFailureCause
} from '../startup/structured-agent-session-failure-text'
import { isBoundProviderChildExitedError } from '../startup/structured-agent-session-acquire-aborts'
import { structuredAgentSessionEndedChildFailure } from '../termination/structured-agent-session-ended-child-failure'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import { structuredAgentSessionCommandRunning } from '../operations/structured-agent-session-command-turn'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { orchestrationMailNotice } from '../../../../shared/agent-session/journal/agent-session-message-source'
import { pendingPromptsAllUnanswerableHere } from '../../../../shared/agent-session/requests/prompts/agent-session-approval-subject'

/** A host-origin submission's original queued card ID, when automatic delivery claimed a card. */
export function hostQueuedCardId(
  submission: Pick<AgentJournalSubmission, 'origin' | 'queuedMessageId'>
): string | undefined {
  return submission.origin === 'host' ? submission.queuedMessageId : undefined
}

/** Follow a queued restart continuation across its generated submission ID. */
export function followRestartSelection(
  session: Pick<StructuredAgentSessionHostSession, 'restartSelection'>,
  submission: Pick<AgentJournalSubmission, 'clientMessageId' | 'origin' | 'queuedMessageId'>
): string | undefined {
  const cardId = hostQueuedCardId(submission)
  const selection = session.restartSelection
  if (selection && cardId !== undefined && cardId === (selection.cardId ?? selection.messageId)) {
    selection.cardId = cardId
    selection.messageId = submission.clientMessageId
  }
  return cardId
}

export function refillNoLongerCurrent(
  session: StructuredAgentSessionHostSession,
  next: AgentJournalSubmission
): boolean {
  const pin = session.restartSelection
  return (
    next.usageLimitContinuation?.resetFromSwitch === false &&
    (pin?.messageId !== next.clientMessageId ||
      'targetAccount' in pin ||
      !pin.current.codexRefill ||
      !pin.current(undefined))
  )
}

// The first child refused before enqueue, and its replacement never took the input.
export function neverReachedAgent(cause?: StructuredAgentSessionStartFailureCause) {
  const fact = cause
    ? structuredAgentSessionStartFailureFact(cause)
    : agentSessionFailureFact('restartFailed')
  return { failure: { ...fact, neverReachedAgent: true as const } }
}

export function undeliveredRefill() {
  return {
    state: 'rejected' as const,
    ...agentSessionFailureWords(
      agentSessionFailureFact('notDelivered', { neverReachedAgent: true }),
      { surface: 'rejection' }
    )
  }
}

export function rejectRefill(
  session: StructuredAgentSessionHostSession,
  next: AgentJournalSubmission,
  fence: number
) {
  return rejectUnreadyInput(session, next, fence, undeliveredRefill(), false)
}

export function restartChecks(
  session: StructuredAgentSessionHostSession,
  next: AgentJournalSubmission
) {
  const pin = session.restartSelection
  return {
    ...(pin?.messageId === next.clientMessageId &&
      !('targetAccount' in pin) && { codexRefill: pin.current.codexRefill }),
    settled: (id: string) => settleRestartSelection(session, id)
  }
}

/** A settled restart send needs no account check and no journal read on the next restart. */
export function settleRestartSelection(
  session: Pick<StructuredAgentSessionHostSession, 'restartSelection'> | undefined,
  messageId: string
): void {
  if (session?.restartSelection?.messageId === messageId) {
    delete session.restartSelection
  }
}

export function settlePublishedRestartSelection(
  session: StructuredAgentSessionHostSession,
  publication: JournalWriterPublication
): void {
  const selection = session.restartSelection
  const dispatch = publication.promptDispatches?.find(
    (entry) => entry.clientMessageId === selection?.messageId
  )
  if (!selection || !dispatch) {
    return
  }
  // A cancelled cut won't be scanned again. Release its trial only on committed non-delivery.
  if (dispatch.state === 'rejected' && dispatch.refillUnsent && 'current' in selection) {
    selection.current.releaseRefill?.()
  }
  // A refused send returned to its card keeps the account check for redelivery.
  const cardId = dispatch.queuedMessageId ?? dispatch.clientMessageId
  if (
    dispatch.state === 'accepted' ||
    (dispatch.state === 'unknown' && 'targetAccount' in selection) ||
    (dispatch.state === 'rejected' &&
      !publication.cards.some(
        (card) => card.messageId === cardId && isUnsettledQueuedMessage(card)
      ))
  ) {
    settleRestartSelection(session, dispatch.clientMessageId)
  }
}

/** Readiness refused this send before handover; its rejection is final. One refused while Orca
 *  quits stays pending instead: the next open holds it for the person. A refusal over the account
 *  stays final even then, since a held send no longer knows which account it was for. */
export async function rejectUnreadyInput(
  session: StructuredAgentSessionHostSession,
  { clientMessageId }: Pick<AgentJournalSubmission, 'clientMessageId'>,
  fence: number,
  outcome: NonNullable<StructuredAgentSessionInputNotAdmitted['outcome']>,
  quitting: boolean
): Promise<null> {
  if (
    !quitting ||
    outcome.rejection?.kind === 'accountSwitchInProgress' ||
    outcome.rejection === staleUsageLimitRefusal
  ) {
    await session.journal.resolveDispatch({ clientMessageId, fence, ...outcome })
    settleRestartSelection(session, clientMessageId)
  }
  return null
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
  const assertChildReady = async (childStopping: boolean): Promise<void> => {
    const current = deps.sessions.get(sessionId) === session && session.child === binding
    if (
      signal?.aborted ||
      disposed ||
      deps.sessions.get(sessionId) !== session ||
      !structuredAgentSessionChildAcceptsInput({
        child: binding,
        current,
        stopping: childStopping,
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
  }
  await assertChildReady(stopping)
  const replayAccount = sendReplayAccount(session.journal, next.clientMessageId)
  let replayIdentityValid = true
  if (replayAccount) {
    replayIdentityValid = Boolean(
      binding.accountHome &&
      agentSessionAccountHomesEqual(replayAccount, binding.accountHome) &&
      (await replayAccountIdentityCurrent(replayAccount))
    )
    if (next.liveTurnId !== undefined && work?.activeTurnId() !== next.liveTurnId) {
      refuseLiveInput()
    }
    await assertChildReady(false)
  }
  const selection = session.restartSelection
  if (
    refillNoLongerCurrent(session, next) ||
    (replayAccount && !replayIdentityValid) ||
    (selection?.messageId === next.clientMessageId &&
      !('targetAccount' in selection
        ? selection.verifiedSuccessor(session, deps.record(sessionId))
        : selection.current(
            binding.accountTarget ?? binding.accountKey,
            deps.record(sessionId)?.launchedAccount?.accountId === 'auth:gemini-api-key'
          )))
  ) {
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...(staleUsageLimitRejection(selection, next.clientMessageId) ??
        agentSessionFailureWords(
          agentSessionFailureFact('accountSwitchInProgress', { neverReachedAgent: true }),
          { surface: 'rejection' }
        ))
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
