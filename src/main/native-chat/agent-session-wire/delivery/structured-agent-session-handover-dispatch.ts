import { STOP_WITHDRAWAL } from '../../agent-session-journal/queued-messages/journal-unsent-send-hold'
import {
  readAgentSessionExecutionOptions,
  type AgentSessionExecutionOptions
} from '#shared/agent-session/options/protocol/agent-session-execution-options'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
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
import {
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionInputOwner
} from './structured-agent-session-input-admission'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { errorMessage } from '../../../../shared/errors/error-message'

/** Adapter throws may be lost replies; never resend. Only explicit rejection proves non-delivery. */
export async function dispatchSafely(
  ctx: AgentSessionHandoverContext,
  {
    clientMessageId,
    liveTurnId,
    sentNow,
    automaticRelease,
    unwatched
  }: Pick<
    StructuredAgentSessionDispatchInput,
    'clientMessageId' | 'liveTurnId' | 'sentNow' | 'automaticRelease' | 'unwatched'
  >,
  body: AgentJournalMessageItem,
  own: AgentJournalMessageItem,
  requestedAt: number,
  executionOptions: AgentSessionExecutionOptions | undefined,
  isCurrent: () => boolean,
  owner: StructuredAgentSessionInputOwner,
  signal?: AbortSignal
): Promise<AgentSessionDispatchOutcome> {
  const { admitFreshInput } = ctx
  try {
    const outcome = await ctx.adapter.dispatch({
      sessionId: ctx.sessionId,
      clientMessageId,
      ...(liveTurnId !== undefined ? { liveTurnId } : {}),
      ...(automaticRelease ? { automaticRelease } : {}),
      ...(unwatched ? { unwatched } : {}),
      ...(sentNow ? { sentNow } : {}),
      ...dispatchedBody(own, body),
      ...(executionOptions ? { executionOptions } : {}),
      ...(signal ? { signal } : {}),
      ...(admitFreshInput
        ? {
            admitFreshInput: (enqueue, _signal, kind) => {
              const pending = admitFreshInput(enqueue, signal, owner, kind)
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
      onModelCommandAdmitted: ctx.recordRanOptions?.modelCommand,
      onExecutionSnapshot: ctx.recordRanOptions?.checkpoint
    })
    return outcome
  } catch (error) {
    if (error instanceof StructuredAgentSessionInputNotAdmitted) {
      throw error
    }
    // This signal affects preparation only; its original reason proves no provider write.
    if (isAbortSignalReason(signal, error)) {
      throw new StructuredAgentSessionInputNotAdmitted(abortedDispatch(ctx, signal))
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
    return { state: 'unknown', reason: errorMessage(error) }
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
function prependedContextOf(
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
  signal: AbortSignal | undefined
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
  return { state: 'rejected', ...STOP_WITHDRAWAL }
}

/** A message from before a switch leaves the old agent's options for those saved with the new one. */
export function effectiveHandoverExecutionOptions(
  record: Pick<AgentSessionRecord, 'providerSwitchedAtFence' | 'options'> | null | undefined,
  submission: { fence: number; targetSelection?: unknown; options?: AgentSessionExecutionOptions }
): AgentSessionExecutionOptions | undefined {
  const switched =
    record?.providerSwitchedAtFence !== undefined &&
    submission.fence < record.providerSwitchedAtFence
  const ext =
    isStructuredAgentSessionTargetSelection(submission.targetSelection) &&
    isExternalStagedTarget(submission.targetSelection)
  return switched && (!submission.targetSelection || ext)
    ? (readAgentSessionExecutionOptions(record.options) ?? undefined)
    : submission.options
}

/** Rewinding to before a compaction offers a message's file restore; only Claude and Codex have
 *  that rewind. Not awaited: compacting writes no files, and a snapshot must never hold it back. */
export function captureCompactionBaseline(
  ctx: Pick<AgentSessionHandoverContext, 'captureTurnBaseline' | 'record'>,
  clientMessageId: string,
  command: string
): void {
  const provider = ctx.record()?.provider
  if (command === 'compact' && (provider === 'claude' || provider === 'codex')) {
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
