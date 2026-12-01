// Commit pending/settlement around an external provider call so concurrent sends remain acceptable.

import { cancelledDispatch, dispatchSafely } from './structured-agent-session-handover-dispatch'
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
import { readContextStructuredAgentSessionTurnScope } from '../observations/structured-agent-session-read-work'
import type { AgentSessionDispatchOutcome } from '../providers/structured-agent-session-adapter'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  handOverStructuredAgentSessionCommand,
  structuredAgentSessionHandoverOrigin
} from '../operations/structured-agent-session-command-turn'
import type { StoppedHistoryDelivery } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { withStoppedHistory } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { structuredAgentSessionRideAlong } from '../structured-agent-session-ride-along'
import {
  markStructuredAgentSessionInputUnadmitted,
  beginStructuredAgentSessionHandover,
  whileStructuredAgentSessionHandingOver
} from './structured-agent-session-handing-over'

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
  let carried: StoppedHistoryDelivery | null = null
  const rideAlong = structuredAgentSessionRideAlong(ctx, submission, body)
  const outgoing = (): AgentJournalMessageItem =>
    rideAlong.outgoing(carried ? withStoppedHistory(body, carried.messages) : body)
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
  const { providerReceipts, sessionId, journal } = ctx
  let handoverCursor: AgentJournalCursor | undefined
  const providerReceipt = providerReceipts && {
    claudeUuidUsed: submission.handedOverAt !== undefined,
    arm: (active: () => boolean) => {
      const cursor = handoverCursor
      if (!cursor || !providerReceipts.hasReaders(sessionId)) {
        return
      }
      const ownsChild = ctx.captureReceiptChild?.() ?? stillCurrent
      return providerReceipts.arm(sessionId, clientMessageId, {
        cursor,
        fence: ctx.fence,
        current: () => ownsChild() && journal.cursor().epoch === cursor.epoch && active()
      })
    }
  }
  const prepare = (fence: number, scope: typeof turnScope) => {
    handoverCursor = undefined
    return journal.prepareHandover(
      { clientMessageId, fence, turnScope: scope, body },
      providerReceipts?.hasReaders(sessionId)
        ? (commit) => {
            handoverCursor = commit.inputChanged ? commit.cursor : undefined
          }
        : undefined
    )
  }
  try {
    carried = await prepare(ctx.fence, turnScope)
    await rideAlong.claim(ctx.fence, turnScope)
  } catch (error) {
    attempt?.end()
    release?.()
    released()
    throw error
  }
  const prepareFresh = async (fence: number): Promise<AgentJournalMessageItem> => {
    ctx.fence = fence
    carried = await prepare(fence, AGENT_JOURNAL_THREAD_SCOPE)
    await rideAlong.claim(fence, AGENT_JOURNAL_THREAD_SCOPE)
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
              unwritten = attempt?.signal.aborted === true
              outcome = unwritten
                ? cancelledDispatch(queued)
                : ownsChild()
                  ? await dispatchSafely(
                      ctx,
                      clientMessageId,
                      outgoing(),
                      requestedAt,
                      submission.options,
                      queued,
                      ownsChild,
                      prepareFresh,
                      attempt?.signal,
                      providerReceipt
                    )
                  : null
              break
            } catch (error) {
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
        })
      } finally {
        release?.()
        released()
      }
    }
  }
}
