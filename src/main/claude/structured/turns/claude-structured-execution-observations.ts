import {
  claudeObservedEffort,
  claudeShownFallbackModel,
  observeClaudeFastModeFacts
} from '../launch/claude-structured-session-options'
import type { ClaudeSession } from '../claude-structured-session-state'
import { claudeSessionStateEndsTurn } from './claude-session-state-turn-over'
import { isRootClaudeFrame } from './claude-turn-opening'

/** Fast routing reports precede this input and cannot vouch for its execution. */
export function claudeExecutionObservations(session: ClaudeSession): Record<string, string> {
  const model =
    session.reportedModelMutation === session.optionMutationSequence
      ? (session.reportedOptions.model ?? session.appliedOptions?.model)
      : session.appliedOptions?.model
  const effort = session.options.has('ultracode')
    ? session.appliedOptions?.effort
    : claudeObservedEffort(session.appliedOptions?.effort, session.appliedOptions?.ultracode)
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {})
  }
}

/** The model to show as Claude's own report. After a refusal fallback only its frames name it. */
export function claudeReportedModel(session: ClaudeSession): string {
  if (!session.modelFallback) {
    session.modelEvidence.report(claudeExecutionObservations(session).model)
  }
  return session.modelEvidence.value
}

/** Retire affected evidence before a control can change the child, even if its answer is lost. */
export function beginClaudeOptionMutation(session: ClaudeSession, key: string): number {
  const previous = session.optionMutationSequence++
  const sequence = session.optionMutationSequence
  if (key === 'model') {
    delete session.appliedOptions
  } else {
    if (session.reportedModelMutation === previous) {
      session.reportedModelMutation = sequence
    }
    if (key === 'effort' && session.appliedOptions) {
      const { effort: _old, ...applied } = session.appliedOptions
      session.appliedOptions = applied
    } else if (key === 'ultracode' && session.appliedOptions) {
      const { ultracode: _old, ...applied } = session.appliedOptions
      session.appliedOptions = applied
    }
  }
  return sequence
}

/** An init names execution; a control answer only acknowledges its input. */
function observeClaudeExecutionModel(
  session: ClaudeSession | null,
  model: string | null | undefined
): { model: string } | null {
  if (!session || !model) {
    return null
  }
  const previous = claudeExecutionObservations(session).model
  if (previous !== model) {
    delete session.appliedOptions
  }
  session.modelEvidence.report(model)
  session.reportedOptions.model = model
  session.reportedModelMutation = session.optionMutationSequence
  return previous !== model ? { model } : null
}

/** A session-scope refusal fallback swaps Claude's session model; a local one (subagent, /btw) does not. */
function observeClaudeModelFallback(
  session: ClaudeSession | null,
  frame: Record<string, unknown>
): boolean {
  const swap =
    frame.type === 'system' && frame.subtype === 'model_refusal_fallback' && frame.scope !== 'local'
      ? { model: frame.fallback_model, replaced: frame.original_model }
      : null
  if (
    !session ||
    typeof swap?.model !== 'string' ||
    typeof swap.replaced !== 'string' ||
    session.modelFallback?.model === swap.model
  ) {
    return false
  }
  // The input Orca sends, which may be an alias of the resolved id Claude names.
  const replaced = session.appliedInputOptions.get('model') ?? swap.replaced
  session.modelFallback = { model: swap.model, replaced }
  session.modelEvidence.report(swap.model)
  return true
}

/** Each model report restates the fallback, so a model write's clear reaches the status too. */
export function observeClaudeFrameModels(
  session: ClaudeSession | null,
  frame: Record<string, unknown>,
  initModel: string | null | undefined
): { model?: string; fallbackModel: string | undefined } | null {
  const shown = session?.modelEvidence.value
  const execution = observeClaudeExecutionModel(session, initModel)
  const fallbackChanged = observeClaudeModelFallback(session, frame)
  // A settings read can prove the model before the host hears of it.
  return session && (execution || fallbackChanged || session.modelEvidence.value !== shown)
    ? { ...execution, fallbackModel: claudeShownFallbackModel(session) }
    : null
}

/** Session facts Claude restates on its frames: Fast mode state and compaction. */
export function observeClaudeSessionFrameFacts(
  session: ClaudeSession,
  frame: Record<string, unknown>
): void {
  observeClaudeFastModeFacts(session, frame)
  observeClaudeCompaction(session, frame)
}

/** Claude reports a compaction's start and end on root status frames; a turn's end ends it too. */
export function observeClaudeCompaction(
  session: Pick<ClaudeSession, 'compacting'>,
  frame: Record<string, unknown>
): void {
  if (frame.type === 'system' && frame.subtype === 'status' && isRootClaudeFrame(frame)) {
    session.compacting = frame.status === 'compacting'
  } else if (frame.type === 'result' || claudeSessionStateEndsTurn(frame)) {
    session.compacting = false
  }
}
