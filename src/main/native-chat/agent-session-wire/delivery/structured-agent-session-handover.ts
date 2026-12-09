// Commit pending/settlement around an external provider call so concurrent sends remain acceptable.

import {
  cancelledDispatch,
  dispatchSafely,
  runPreDispatchBaseline
} from './structured-agent-session-handover-dispatch'
import type { UnsentSendHold } from '../../agent-session-journal/queued-messages/journal-unsent-send-hold'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import type { AgentSessionHandoverContext } from '../host/structured-agent-session-host-types'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { resolveHandover } from '../operations/structured-agent-session-operation-settlement'
import { tellPickedMessageAdmitted } from '../operations/structured-agent-session-message-admitted'
import { readContextStructuredAgentSessionTurnScope } from '../observations/structured-agent-session-read-work'
import type { AgentSessionDispatchOutcome } from '../providers/structured-agent-session-adapter'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  handOverStructuredAgentSessionCommand,
  structuredAgentSessionHandoverOrigin
} from '../operations/structured-agent-session-command-turn'
import type { StoppedHistoryDelivery } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { withStoppedHistory } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { withProviderHandoffContext } from '../operations/structured-agent-session-provider-handoff'
import { structuredAgentSessionRideAlong } from '../structured-agent-session-ride-along'
import {
  markStructuredAgentSessionInputUnadmitted,
  beginStructuredAgentSessionHandover,
  whileStructuredAgentSessionHandingOver
} from './structured-agent-session-handing-over'
import {
  assertHandoverBudget,
  normalizeBudgetHandoverFailure,
  continueBudgetCheckedHandover,
  prepareBudgetCheckedHandover,
  StructuredAgentSessionBudgetBlocked,
  waitForBudgetBlockedHandover
} from './structured-agent-session-budget-wait'
import { readHandoverProviderContext } from './structured-agent-session-handover-provider-context'

/** One input operation runs provider work outside ordering and commits its result inside it. */
export type StructuredAgentSessionPendingHandover = {
  run: (commit: (resolve: () => Promise<void>) => Promise<void>) => Promise<void>
}

/** Register abort before pending-row commit so Stop cannot fall between them.
 * Pending before dispatch makes crash delivery uncertain, never provably unwritten. */
export async function beginSubmissionHandover(
  ctx: AgentSessionHandoverContext,
  submission: AgentJournalSubmission,
  stillCurrent: () => boolean,
  isBound: () => boolean
): Promise<StructuredAgentSessionPendingHandover | null> {
  const { clientMessageId } = submission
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
    await whileStructuredAgentSessionHandingOver(
      ctx.journal,
      clientMessageId,
      async () => handOverStructuredAgentSessionCommand(ctx, submission, body),
      ctx.workChanged
    )
    return null
  }
  // Join only current turns; persist stopped-history carry before writing to the provider.
  const turnScope = await readContextStructuredAgentSessionTurnScope(ctx)
  // Notify before registering handover abort/finalizer so a throwing listener cannot strand Close.
  tellPickedMessageAdmitted(ctx, submission, body, turnScope.kind !== 'thread')
  let carried: StoppedHistoryDelivery | null = null
  let providerHandoffText: string | null = null
  let providerHandoffPending = false
  const rideAlong = structuredAgentSessionRideAlong(ctx, submission, body)
  const outgoing = (): AgentJournalMessageItem => {
    const withRide = rideAlong.outgoing(carried ? withStoppedHistory(body, carried.messages) : body)
    return providerHandoffText
      ? withProviderHandoffContext(withRide, providerHandoffText)
      : withRide
  }
  const loadProviderHandoff = async (): Promise<void> => {
    const handoff = await readHandoverProviderContext(ctx, clientMessageId, body)
    providerHandoffPending = handoff.pending
    providerHandoffText = handoff.text
  }
  let ownsChild = stillCurrent
  let closing: UnsentSendHold['cause'] | undefined
  let unwritten = false
  const release = ctx.deliveryOrder?.activateSend(ctx.sessionId, clientMessageId)
  // Pending rows precede the adapter’s held-send evidence.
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
  const queued = submission.queuedMessageId !== undefined
  try {
    carried = await prepareBudgetCheckedHandover(ctx.journal, {
      clientMessageId,
      fence: ctx.fence,
      turnScope,
      body
    })
    await loadProviderHandoff()
    await rideAlong.claim(ctx.fence, turnScope)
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
    carried = await prepareBudgetCheckedHandover(ctx.journal, {
      clientMessageId,
      fence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      body
    })
    await loadProviderHandoff()
    await rideAlong.claim(fence, AGENT_JOURNAL_THREAD_SCOPE)
    if (!baselineCaptured) {
      await ensurePreDispatchBaseline(true)
    }
    return outgoing()
  }
  // Preserve handover time so turn-open cannot re-anchor elapsed work.
  let requestedAt: number
  try {
    requestedAt = await structuredAgentSessionHandoverOrigin(ctx.journal, submission)
  } catch (error) {
    attempt?.end()
    release?.()
    released()
    throw error
  }
  return {
    run: async (commit) => {
      try {
        let outcome: AgentSessionDispatchOutcome | null
        try {
          for (;;) {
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
                await assertHandoverBudget(ctx, clientMessageId)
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
                ? cancelledDispatch(queued)
                : ownsChild()
                  ? await dispatchSafely(
                      ctx,
                      clientMessageId,
                      outgoing(),
                      body,
                      requestedAt,
                      submission.options,
                      queued,
                      ownsChild,
                      prepareFresh,
                      attempt?.signal
                    )
                  : null
              break
            } catch (caught) {
              const error = normalizeBudgetHandoverFailure(body, caught)
              if (error instanceof StructuredAgentSessionBudgetBlocked) {
                await waitForBudgetBlockedHandover(
                  ctx,
                  clientMessageId,
                  released,
                  error,
                  ownsChild,
                  attempt?.signal
                )
                continue
              }
              if (!(error instanceof StructuredAgentSessionInputNotAdmitted)) {
                throw error
              }
              if (error.outcome) {
                unwritten = true
                outcome = error.outcome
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
              const next = await continueBudgetCheckedHandover(
                ctx,
                clientMessageId,
                released,
                ownsChild,
                prepareFresh,
                error.reason,
                attempt?.signal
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
            reason: error instanceof Error ? error.message : String(error)
          }
        } finally {
          markStructuredAgentSessionInputUnadmitted(ctx.journal, clientMessageId, released, false)
          attempt?.end()
        }
        // Provider proof must precede the host tail that may be closing its child.
        if (outcome?.state !== 'unknown' && (!unwritten || !closing)) {
          await resolveHandover(ctx, clientMessageId, outcome)
        }
        await commit(async () => {
          if (outcome?.state === 'unknown') {
            await resolveHandover(
              { ...ctx, fence: ctx.record()?.lease.runtimeFence ?? ctx.fence },
              clientMessageId,
              outcome
            )
          }
          if (unwritten && closing) {
            await (closing && ctx.holdClosedInput
              ? ctx.holdClosedInput(clientMessageId, ctx.fence, closing)
              : resolveHandover(ctx, clientMessageId, outcome))
          }
          if (!outcome || outcome.state === 'admitted') {
            await ctx.settleEndedInput?.(released)
          }
          if (outcome?.state === 'accepted' || outcome?.state === 'admitted') {
            await ctx.recordRanOptions?.({
              message: submission.options,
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

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}
