// Commit pending/settlement around an external provider call so concurrent sends remain acceptable.

import {
  abortedDispatch,
  captureCompactionBaseline,
  dispatchSafely,
  effectiveHandoverExecutionOptions,
  runPreDispatchBaseline
} from './structured-agent-session-handover-dispatch'
import type { UnsentSendHold } from '../../agent-session-journal/queued-messages/journal-unsent-send-hold'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  liveInputNotDelivered,
  MAX_INPUT_PREPARATION_PASSES,
  refuseLiveInput,
  type HandoverRelease
} from '../providers/structured-agent-session-dispatch-input'
import { opensUnwatchedTurn } from './structured-agent-session-unwatched-turn'
import {
  hasInputOffer,
  StructuredAgentSessionInputNotAdmitted
} from './structured-agent-session-input-admission'
import type { AgentSessionHandoverContext } from '../host/structured-agent-session-host-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { resolveHandover } from '../operations/structured-agent-session-operation-settlement'
import { tellPickedMessageAdmitted } from '../operations/structured-agent-session-message-admitted'
import { readContextStructuredAgentSessionTurnScope } from '../observations/structured-agent-session-read-work'
import type { AgentSessionDispatchOutcome } from '../providers/structured-agent-session-adapter'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { handOverStructuredAgentSessionCommand } from '../operations/structured-agent-session-command-turn'
import {
  type StoppedHistoryDelivery,
  isPromptCommand,
  withStoppedHistory
} from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { noteChatSwitchHandover } from '../../../telemetry/native-chat-switch-outcome'
import { errorMessage } from '#shared/errors/error-message'
import {
  buildStructuredAgentSessionProviderHandoffText as buildHandoffText,
  hasConversationHistorySinceClear,
  hasProviderHandoffBeenConsumed
} from '../operations/structured-agent-session-provider-handoff'
import { structuredAgentSessionRideAlong } from '../structured-agent-session-ride-along'
import {
  markStructuredAgentSessionHandoverPrepared,
  markStructuredAgentSessionInputUnadmitted,
  beginStructuredAgentSessionHandover,
  whileStructuredAgentSessionHandingOver
} from './structured-agent-session-handing-over'

/** One input operation runs provider work outside ordering and commits its result inside it. */
export type StructuredAgentSessionPendingHandover = {
  run: (commit: (resolve: () => Promise<void>) => Promise<void>) => Promise<void>
}

/** Register abort before preparation so Stop cannot fall between them.
 * The send stays queued until its claim right before the provider write: a crash while it is
 * prepared leaves it provably unwritten, one after the claim leaves it uncertain. */
export async function beginSubmissionHandover(
  ctx: AgentSessionHandoverContext,
  submission: AgentJournalSubmission & HandoverRelease,
  stillCurrent: () => boolean,
  isBound: () => boolean
): Promise<StructuredAgentSessionPendingHandover | null> {
  const { clientMessageId, liveTurnId } = submission
  const body = await ctx.journal.reads.itemBody(agentJournalSubmissionKey(clientMessageId))
  if (body?.kind !== 'message') {
    await ctx.journal.resolveDispatch({
      clientMessageId,
      state: 'rejected',
      ...agentSessionFailureWords(agentSessionFailureFact('hostFault'), { surface: 'rejection' }),
      fence: ctx.fence
    })
    return null
  }
  if (body.command) {
    const { name } = body.command
    await whileStructuredAgentSessionHandingOver(
      ctx.journal,
      clientMessageId,
      async () =>
        handOverStructuredAgentSessionCommand(ctx, submission, body, () =>
          captureCompactionBaseline(ctx, clientMessageId, name)
        ),
      ctx.workChanged
    )
    return null
  }
  const unwatched = await opensUnwatchedTurn(ctx.journal, submission, body)
  // Join only current turns; persist stopped-history carry before writing to the provider.
  const turnScope = await readContextStructuredAgentSessionTurnScope(ctx)
  // Quit closes only handovers already registered; nothing may await between this check and that.
  if (ctx.quitting?.()) {
    return null
  }
  // Notify before registering handover abort/finalizer so a throwing listener cannot strand Close.
  tellPickedMessageAdmitted(ctx, submission, body, turnScope.kind !== 'thread')
  const executionOptions = effectiveHandoverExecutionOptions(ctx.record?.(), submission)
  let carried: StoppedHistoryDelivery | null = null
  let providerHandoffText: string | null = null
  let providerHandoffPending = false
  const rideAlong = structuredAgentSessionRideAlong(ctx, submission, body)
  const outgoing = (): AgentJournalMessageItem =>
    rideAlong.outgoing(
      carried ? withStoppedHistory(body, carried.messages) : body,
      providerHandoffText
    )
  let clearConsumedHandoff = false
  const loadProviderHandoff = async (): Promise<void> => {
    clearConsumedHandoff = false
    const rec = ctx.record?.()
    const boundary = rec?.providerContextBoundary
    const switched = boundary?.operationId.startsWith('switch:') ? boundary.afterFence : undefined
    const pending = rec?.providerHandoff?.contextRequired === true
    const fence = pending ? rec?.providerSwitchedAtFence : switched
    const retained = ctx.journal.retainedHandoffs
    let needsHandoff = (pending || switched !== undefined) && !isPromptCommand(body)
    if (needsHandoff && fence !== undefined) {
      if (
        retained.switchFence === fence ||
        (await hasProviderHandoffBeenConsumed(ctx.journal, fence, clientMessageId, ctx.fence))
      ) {
        retained.switchFence = fence
        if (pending) {
          clearConsumedHandoff = true
        }
        needsHandoff = false
      } else if (!pending) {
        // An empty switch never owed history. Ignore messages written by the destination itself.
        needsHandoff = await hasConversationHistorySinceClear(ctx.journal, fence - 1)
      }
    }
    providerHandoffPending = pending && needsHandoff
    providerHandoffText = needsHandoff
      ? await buildHandoffText(
          ctx.journal,
          clientMessageId,
          ctx.fence,
          carried?.messages.map((message) => message.clientMessageId)
        )
      : null
    noteChatSwitchHandover(ctx.sessionId, submission, needsHandoff && !providerHandoffText)
  }
  let ownsChild = stillCurrent
  let closing: UnsentSendHold['cause'] | undefined
  let unwritten = false
  let preparedFence = submission.fence
  // Preserve the first preparation's time so neither the claim nor turn-open re-anchors elapsed work.
  let requestedAt: number | undefined
  let claimed: { fence: number; scope: typeof turnScope; carries: readonly string[] } | undefined
  let lost = false
  let fresh = false
  const release = ctx.deliveryOrder?.activateSend(ctx.sessionId, clientMessageId)
  // Precedes the adapter’s held-send evidence.
  const released = beginStructuredAgentSessionHandover(
    ctx.journal,
    clientMessageId,
    ctx.workChanged,
    {
      close: (cause) => {
        closing = cause
      }
    }
  )
  const attempt = ctx.acquireAborts?.begin(ctx.sessionId, true, false, isBound)
  const prepare = async (fence: number, scope: typeof turnScope) => {
    const prepared = await ctx.journal.prepareHandover({
      clientMessageId,
      fence,
      turnScope: scope,
      body
    })
    requestedAt ??= prepared.at
    carried = prepared.carried
    await loadProviderHandoff()
    await rideAlong.claim(fence, scope, prepared.personal)
  }
  const claim = async (fence: number): Promise<void> => {
    const scope = fresh
      ? AGENT_JOURNAL_THREAD_SCOPE
      : await readContextStructuredAgentSessionTurnScope(ctx)
    const carries = carried?.covers ?? []
    if (clearConsumedHandoff) {
      await ctx.clearProviderHandoff?.()
      clearConsumedHandoff = false
    }
    await rideAlong.markRead(fence)
    if (
      claimed &&
      claimed.fence === fence &&
      claimed.scope.kind === scope.kind &&
      (scope.kind !== 'turn' ||
        (claimed.scope.kind === 'turn' && claimed.scope.turnItemId === scope.turnItemId)) &&
      claimed.carries.length === carries.length &&
      claimed.carries.every((id, i) => id === carries[i])
    ) {
      return
    }
    const won = await ctx.journal
      .claimHandover({
        clientMessageId,
        fence,
        turnScope: scope,
        acceptedSequence: submission.acceptedSequence,
        carries,
        handedOverAt: requestedAt!,
        renew: claimed !== undefined
      })
      .catch((error: unknown) => {
        if (!claimed) {
          closing ??= 'hostRestarted'
          throw new StructuredAgentSessionInputNotAdmitted(liveInputNotDelivered())
        }
        throw error
      })
    if (!won) {
      lost = true
      refuseLiveInput()
    }
    claimed = { fence, scope, carries }
    preparedFence = fence
  }
  try {
    await prepare(ctx.fence, turnScope)
    // Older clients wait for this moment, not for the claim.
    markStructuredAgentSessionHandoverPrepared(ctx.journal, clientMessageId, released)
    ctx.handoverBegan?.()
  } catch (error) {
    attempt?.end()
    release?.()
    released()
    throw error
  }
  let baselineCaptured = false
  const ensurePreDispatchBaseline = async (allowSnapshot: boolean): Promise<void> => {
    if (isSignalAborted(attempt?.signal) || !ownsChild()) {
      return
    }
    const shouldSnapshot = allowSnapshot && !baselineCaptured && body.origin !== 'automation-run'
    await runPreDispatchBaseline(ctx, clientMessageId, attempt?.signal, !shouldSnapshot)
    if (shouldSnapshot && !isSignalAborted(attempt?.signal)) {
      baselineCaptured = true
    }
  }
  const prepareFresh = async (fence: number): Promise<AgentJournalMessageItem> => {
    ctx.fence = fence
    fresh = true
    await prepare(fence, AGENT_JOURNAL_THREAD_SCOPE)
    if (!baselineCaptured) {
      await ensurePreDispatchBaseline(true)
    }
    return outgoing()
  }
  const checkDelivery = (
    outcome: AgentSessionDispatchOutcome | null
  ): AgentSessionDispatchOutcome | null => {
    if (
      (outcome?.state === 'admitted' || outcome?.state === 'accepted') &&
      (!claimed || !hasInputOffer(outcome))
    ) {
      console.warn('Agent reported delivery without a handover')
      return { state: 'unknown', reason: 'Agent reported delivery without a handover' }
    } else if (claimed && unwritten && closing) {
      unwritten = false
      return { state: 'unknown', reason: 'Closed after handover' }
    } else if (outcome?.state === 'unknown' && !claimed) {
      unwritten = true
      return liveInputNotDelivered()
    }
    return outcome
  }
  return {
    run: async (commit) => {
      try {
        let outcome: AgentSessionDispatchOutcome | null
        try {
          for (let pass = 1; ; pass++) {
            try {
              markStructuredAgentSessionInputUnadmitted(
                ctx.journal,
                clientMessageId,
                released,
                false
              )
              if (attempt?.signal.aborted !== true && ownsChild()) {
                await rideAlong.prepareCatchUp(attempt?.signal)
                await ensurePreDispatchBaseline(turnScope.kind === 'thread')
                if (
                  !isSignalAborted(attempt?.signal) &&
                  ownsChild() &&
                  ctx.continueInput &&
                  (await ctx.accountRefreshDue?.(attempt?.signal))
                ) {
                  throw new StructuredAgentSessionInputNotAdmitted(undefined, 'account')
                }
              }
              unwritten = attempt?.signal.aborted === true
              outcome = unwritten
                ? abortedDispatch(ctx, attempt?.signal)
                : ownsChild()
                  ? await dispatchSafely(
                      ctx,
                      { ...submission, ...(unwatched ? { unwatched: true as const } : {}) },
                      outgoing(),
                      body,
                      requestedAt!,
                      executionOptions,
                      ownsChild,
                      { prepare: prepareFresh, claim, isCurrent: ownsChild },
                      attempt?.signal
                    )
                  : null
              break
            } catch (error) {
              if (!(error instanceof StructuredAgentSessionInputNotAdmitted)) {
                throw error
              }
              if (error.outcome || liveTurnId !== undefined) {
                unwritten = true
                outcome = error.outcome ?? liveInputNotDelivered()
                break
              }
              if (pass === MAX_INPUT_PREPARATION_PASSES) {
                unwritten = true
                outcome = { ...liveInputNotDelivered(), returnCard: true }
                break
              }
              if (!ctx.continueInput) {
                throw error
              }
              markStructuredAgentSessionInputUnadmitted(
                ctx.journal,
                clientMessageId,
                released,
                true,
                attempt?.signal,
                error.reason === 'auto' ? 'auto' : undefined
              )
              const next = await ctx.continueInput(
                attempt?.signal,
                async (fence) => {
                  await prepareFresh(fence)
                },
                error.reason
              )
              if (next.kind === 'failed') {
                unwritten = true
                ctx.fence = next.fence
                outcome = next.outcome
                break
              }
              ownsChild = next.isCurrent
            }
          }
        } catch (error) {
          outcome = {
            state: 'unknown',
            reason: errorMessage(error)
          }
        } finally {
          markStructuredAgentSessionInputUnadmitted(ctx.journal, clientMessageId, released, false)
          attempt?.end()
        }
        // Settled or withdrawn by another owner while it was prepared.
        if (lost) {
          return
        }
        outcome = checkDelivery(outcome)
        // Provider proof must precede the host tail that may be closing its child.
        if (outcome?.state !== 'unknown' && (!unwritten || !closing)) {
          await resolveHandover(ctx, clientMessageId, outcome, !!claimed)
        }
        await commit(async () => {
          if (outcome?.state === 'unknown') {
            await rideAlong.uncertain()
            await resolveHandover(
              { ...ctx, fence: ctx.record()?.lease.runtimeFence ?? ctx.fence },
              clientMessageId,
              outcome,
              !!claimed
            )
          }
          if (unwritten && closing) {
            await (ctx.holdClosedInput?.(clientMessageId, preparedFence, closing) ??
              resolveHandover(ctx, clientMessageId, outcome, !!claimed))
          }
          if (!outcome || outcome.state === 'admitted') {
            await ctx.settleEndedInput?.(released)
          }
          if (outcome?.state === 'accepted' || outcome?.state === 'admitted') {
            await ctx.recordRanOptions?.({
              message: executionOptions,
              executed: outcome.ranOptions
            })
            await rideAlong.taken(ctx.fence)
          }
          // Clear providerHandoff only once accepted (late rejections with neverReachedAgent retry with context).
          if (outcome?.state === 'accepted' && providerHandoffPending) {
            await ctx.clearProviderHandoff?.()
          }
        })
      } finally {
        release?.()
        released()
      }
    }
  }
}

const isSignalAborted = (signal?: AbortSignal) => signal?.aborted === true
