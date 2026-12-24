import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import {
  isExternalStagedTarget,
  isStructuredAgentSessionTargetSelection
} from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { isAbortSignalReason } from '../../../../shared/concurrency/abort-signal-reason'
import { isWorkspaceRestoreWaitTimeoutError } from '../../checkpoints/rewind-checkpoint-workspace-scope'
import { isAgentSessionOptionRejectedError } from '../options/structured-agent-session-option-error'
import type { AgentSessionHandoverContext } from '../host/structured-agent-session-host-types'
import type { AgentSessionDispatchOutcome } from '../providers/structured-agent-session-adapter'
import {
  refuseLiveInput,
  type AgentSessionPrependedContext,
  type StructuredAgentSessionDispatchInput
} from '../providers/structured-agent-session-dispatch-input'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { messageWords } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { isBoundProviderChildExitedError } from '../startup/structured-agent-session-acquire-aborts'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '../../../../shared/agent-session/failures/agent-session-failure'

/** Adapter throws may be lost replies; never resend. Only explicit rejection proves non-delivery. */
export async function dispatchSafely(
  ctx: AgentSessionHandoverContext,
  {
    clientMessageId,
    liveTurnId
  }: Pick<StructuredAgentSessionDispatchInput, 'clientMessageId' | 'liveTurnId'>,
  body: AgentJournalMessageItem,
  own: AgentJournalMessageItem,
  requestedAt: number,
  executionOptions: AgentSessionExecutionOptions | undefined,
  queued: boolean,
  isCurrent: () => boolean,
  prepare: (fence: number) => Promise<AgentJournalMessageItem>,
  signal?: AbortSignal
): Promise<AgentSessionDispatchOutcome> {
  const { admitFreshInput } = ctx
  try {
    const outcome = await ctx.adapter.dispatch({
      sessionId: ctx.sessionId,
      clientMessageId,
      ...(liveTurnId !== undefined ? { liveTurnId } : {}),
      ...dispatchedBody(own, body),
      ...(executionOptions ? { executionOptions } : {}),
      ...(signal ? { signal } : {}),
      ...(admitFreshInput
        ? {
            admitFreshInput: (enqueue, _signal, kind) => {
              const pending = admitFreshInput(enqueue, signal, prepare, kind)
              if (liveTurnId === undefined) {
                return pending
              }
              return pending.then((result) =>
                result.kind === 'acquire' ? refuseLiveInput() : result
              )
            }
          }
        : {}),
      isCurrent,
      fence: ctx.fence,
      requestedAt,
      onInputPreparation: ctx.recordRanOptions?.prepareInput,
      onExecutionSnapshot: ctx.recordRanOptions?.checkpoint
    })
    return outcome
  } catch (error) {
    if (error instanceof StructuredAgentSessionInputNotAdmitted) {
      throw error
    }
    // This signal affects preparation only; its original reason proves no provider write.
    if (isAbortSignalReason(signal, error)) {
      throw new StructuredAgentSessionInputNotAdmitted(abortedDispatch(ctx, signal, queued))
    }
    if (isAgentSessionOptionRejectedError(error)) {
      return {
        state: 'rejected',
        ...agentSessionFailureWords(
          error.rejection ??
            agentSessionFailureFact('providerRejected', { detail: providerDiagnosticOf(error) }),
          { ...ctx.failureTextContext, surface: 'rejection' }
        )
      }
    }
    return { state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
  }
}

/** `sent`, and where Orca's context ends in it. Its `quoted` spans place the quotes in `own`'s
 *  words, so they go only where those words can be found in `sent`. */
export function dispatchedBody(
  own: AgentJournalMessageItem,
  sent: AgentJournalMessageItem
): Pick<StructuredAgentSessionDispatchInput, 'body' | 'prependedContext'> {
  const prependedContext = prependedContextOf(own, sent)
  if (prependedContext) {
    return { body: sent, prependedContext }
  }
  if (sent === own) {
    return { body: sent }
  }
  const { quoted: _quoted, ...unplaced } = sent
  return { body: unplaced }
}

/** Where Orca's context ends in `sent`: every prepend keeps the person's own blocks after it, or
 *  merges a words-only message into one text block ending with its words. */
export function prependedContextOf(
  own: AgentJournalMessageItem,
  sent: AgentJournalMessageItem
): AgentSessionPrependedContext | undefined {
  if (sent === own) {
    return undefined
  }
  const blocks = sent.blocks.length - own.blocks.length
  if (blocks > 0 && own.blocks.every((block, index) => sent.blocks[blocks + index] === block)) {
    return { blocks }
  }
  const [merged] = sent.blocks
  const words = messageWords(own)
  return sent.blocks.length === 1 && merged?.type === 'text' && merged.text.endsWith(words)
    ? { textChars: merged.text.length - words.length }
    : undefined
}

/** An unexpected exit of the bound child before provider write is an exit failure, never user Stop. */
export function abortedDispatch(
  ctx: Pick<AgentSessionHandoverContext, 'failureTextContext'>,
  signal: AbortSignal | undefined,
  queued: boolean
): Extract<AgentSessionDispatchOutcome, { state: 'rejected' }> {
  if (isBoundProviderChildExitedError(signal?.reason)) {
    const fact = signal.reason.failure ?? agentSessionFailureFact('providerExited')
    return {
      state: 'rejected',
      ...agentSessionFailureWords(
        { ...fact, neverReachedAgent: true },
        { ...ctx.failureTextContext, surface: 'rejection' }
      )
    }
  }
  return cancelledDispatch(queued)
}

/** Non-delivery proof applies only to queued handoffs; direct sends still owe stopped-history handling. */
export function cancelledDispatch(
  neverReachedAgent: boolean
): Extract<AgentSessionDispatchOutcome, { state: 'rejected' }> {
  return {
    state: 'rejected',
    ...agentSessionFailureWords(
      agentSessionFailureFact('cancelled', neverReachedAgent ? { neverReachedAgent } : {}),
      { surface: 'rejection' }
    )
  }
}

export function effectiveHandoverExecutionOptions(
  record: { providerSwitchedAtFence?: number } | null | undefined,
  submission: { fence: number; targetSelection?: unknown; options?: AgentSessionExecutionOptions }
): AgentSessionExecutionOptions | undefined {
  const switched =
    record?.providerSwitchedAtFence !== undefined &&
    submission.fence < record.providerSwitchedAtFence
  const ext =
    isStructuredAgentSessionTargetSelection(submission.targetSelection) &&
    isExternalStagedTarget(submission.targetSelection)
  return switched && (!submission.targetSelection || ext) ? undefined : submission.options
}

/** Rewinding to before a compaction offers a message's file restore. A portable agent has no such
 *  rewind. Not awaited: compacting writes no files, and a snapshot must never hold it back. */
export function captureCompactionBaseline(
  ctx: Pick<AgentSessionHandoverContext, 'agents' | 'captureTurnBaseline' | 'record'>,
  clientMessageId: string,
  command: string
): void {
  const provider = ctx.record()?.provider
  if (command === 'compact' && !(provider && ctx.agents.capabilities(provider)?.portableRewind)) {
    void ctx.captureTurnBaseline?.(clientMessageId)?.catch(() => undefined)
  }
}

/** Run pre-dispatch baseline capture/restore-fence wait; fail closed with a rejected outcome on fence timeout. */
export async function runPreDispatchBaseline(
  ctx: Pick<AgentSessionHandoverContext, 'captureTurnBaseline' | 'failureTextContext'>,
  clientMessageId: string,
  signal: AbortSignal | undefined,
  skipSnapshot: boolean
): Promise<void> {
  try {
    await ctx.captureTurnBaseline?.(clientMessageId, signal, skipSnapshot)
  } catch (error) {
    if (isWorkspaceRestoreWaitTimeoutError(error)) {
      throw new StructuredAgentSessionInputNotAdmitted({
        state: 'rejected',
        ...agentSessionFailureWords(
          agentSessionFailureFact('hostFault', { neverReachedAgent: true }),
          { ...ctx.failureTextContext, surface: 'rejection' }
        )
      })
    }
    throw error
  }
}
