// Commit pending/settlement around an external provider call so concurrent sends remain acceptable.

import {
  abortedDispatch,
  dispatchSafely,
  effectiveHandoverExecutionOptions,
  runPreDispatchBaseline
} from './structured-agent-session-handover-dispatch'
import type { UnsentSendHold } from '../../agent-session-journal/queued-messages/journal-unsent-send-hold'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { liveInputNotDelivered } from '../providers/structured-agent-session-dispatch-input'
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
import {
  type StoppedHistoryDelivery,
  isPromptCommand,
  withStoppedHistory
} from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { noteChatSwitchHandover } from '../../../telemetry/native-chat-switch-outcome'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  buildStructuredAgentSessionProviderHandoffText as buildHandoffText,
  hasProviderHandoffBeenConsumed
} from '../operations/structured-agent-session-provider-handoff'
import { structuredAgentSessionRideAlong } from '../structured-agent-session-ride-along'
import {
  markStructuredAgentSessionInputUnadmitted,
  beginStructuredAgentSessionHandover,
  whileStructuredAgentSessionHandingOver
} from './structured-agent-session-handing-over'

function readRequiredOpenWorkerTaskHandoff(
  ctx: Pick<AgentSessionHandoverContext, 'hasOpenDispatch' | 'readOpenWorkerTaskHandoff'>,
  record: AgentSessionRecord
): string | null {
  const hasOpen = ctx.hasOpenDispatch?.(record) === true
  if (hasOpen && !ctx.readOpenWorkerTaskHandoff) {
    throw new Error('Open worker task handoff reader is unavailable.')
  }
  const text = ctx.readOpenWorkerTaskHandoff?.(record)?.trim() || null
  if (hasOpen && !text) {
    throw new Error('Open worker task handoff text could not be built.')
  }
  return text
}

async function resolveProviderHandoffRequirement(
  ctx: AgentSessionHandoverContext,
  body: AgentJournalMessageItem,
  clientMessageId: string
): Promise<{ needsHandoff: boolean; openWorkerTaskHandoff: string | null }> {
  const rec = ctx.record?.()
  let needsHandoff = rec?.providerHandoff?.contextRequired === true && !isPromptCommand(body)
  if (
    needsHandoff &&
    rec?.providerSwitchedAtFence !== undefined &&
    (await hasProviderHandoffBeenConsumed(
      ctx.journal,
      rec.providerSwitchedAtFence,
      clientMessageId,
      ctx.fence
    ))
  ) {
    await ctx.clearProviderHandoff?.()
    needsHandoff = false
  }
  const openWorkerTaskHandoff =
    needsHandoff && rec && rec.providerHandoff?.sameAgentRecovery !== true
      ? readRequiredOpenWorkerTaskHandoff(ctx, rec)
      : null
  return { needsHandoff, openWorkerTaskHandoff }
}

/** One input operation runs provider work outside ordering and commits its result inside it. */
export type StructuredAgentSessionPendingHandover = {
  run: (commit: (resolve: () => Promise<void>) => Promise<void>) => Promise<void>
}

/** Register abort before pending-row commit so Stop cannot fall between them.
 * Pending before dispatch makes crash delivery uncertain, never provably unwritten. */
export async function beginSubmissionHandover(
  ctx: AgentSessionHandoverContext,
  submission: AgentJournalSubmission & { liveTurnId?: string },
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
  let ownsChild = stillCurrent
  let closing: UnsentSendHold['cause'] | undefined
  let unwritten = false
  let preparedFence = ctx.fence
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
  const prepare = async (fence: number, scope: typeof turnScope) => {
    const handoff = await resolveProviderHandoffRequirement(ctx, body, clientMessageId)
    const prepared = await ctx.journal.prepareHandover({
      clientMessageId,
      fence,
      turnScope: scope,
      body
    })
    preparedFence = fence
    carried = prepared.carried
    providerHandoffPending = handoff.needsHandoff
    providerHandoffText = handoff.needsHandoff
      ? await buildHandoffText(
          ctx.journal,
          clientMessageId,
          ctx.fence,
          carried?.messages.map((message) => message.clientMessageId),
          handoff.openWorkerTaskHandoff
        )
      : null
    noteChatSwitchHandover(ctx.sessionId, submission, handoff.needsHandoff && !providerHandoffText)
    await rideAlong.claim(fence, scope, prepared.personal)
  }
  try {
    await prepare(ctx.fence, turnScope)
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
    await prepare(fence, AGENT_JOURNAL_THREAD_SCOPE)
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
                      submission,
                      outgoing(),
                      body,
                      requestedAt,
                      executionOptions,
                      ownsChild,
                      prepareFresh,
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
        // Provider proof must precede the host tail that may be closing its child.
        if (outcome?.state !== 'unknown' && (!unwritten || !closing)) {
          await resolveHandover(ctx, clientMessageId, outcome)
        }
        await commit(async () => {
          if (outcome?.state === 'unknown') {
            await rideAlong.uncertain()
            await resolveHandover(
              { ...ctx, fence: ctx.record()?.lease.runtimeFence ?? ctx.fence },
              clientMessageId,
              outcome
            )
          }
          if (unwritten && closing) {
            await (ctx.holdClosedInput?.(clientMessageId, preparedFence, closing) ??
              resolveHandover(ctx, clientMessageId, outcome))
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
