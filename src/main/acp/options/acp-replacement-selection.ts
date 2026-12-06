// After an agent's sign-in changed under a chat (a backend replacement), the chat keeps the model
// and effort it ran on, or pauses saying which is gone; it never silently takes the new default.

import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { ProviderDiagnostic } from '../../../shared/agent-session/failures/agent-session-provider-diagnostic'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { acpAuthenticationRequired, acpPromptErrorDetail } from '../turns/acp-prompt-failure'
import { temporaryAcpProviderAnswer, type AcpAgentError } from '../transport/acp-errors'
import type { AcpStructuredOptions } from './acp-structured-options'
import { acpIsBackendReplacementReason } from '../session/start/acp-session-reopen-failure'
import type { AgentSessionSelectionPart } from '../../../shared/agent-session/failures/agent-session-selection'
import {
  effortLabelOf,
  judgeReplacementSelection,
  readBackReplacementSelection,
  type ReplacementSelectionIntent
} from './acp-replacement-selection-judge'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'

/** The pause, before the message reaches the agent: it stays in the chat for an explicit retry.
 *  `model` and `effort` are as the chat lists them, for the words; `detail` is the agent's own
 *  refusal, which the fact carries to every surface's Details. */
export function replacementSelectionPause(
  which: AgentSessionSelectionPart,
  model: string,
  effort: string | undefined,
  resetsAt?: number,
  detail?: ProviderDiagnostic
): AgentSessionOptionRejectedError {
  const fact = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
    ...(detail ? { detail } : {}),
    selection: {
      which,
      model,
      ...(effort ? { effort } : {}),
      ...(resetsAt ? { resetsAt } : {})
    }
  })
  return new AgentSessionOptionRejectedError(
    `${which === 'effort' ? `${effort ?? ''} effort for ${model}` : model} is not available after the sign-in changed`,
    'optionRejected',
    fact
  )
}

type ReplacementSession = {
  options: AcpStructuredOptions
  spec: { dialect: Pick<AcpDialect, 'levelModelId'> }
  syncResumeCursor?: () => void
}

/** Keeps the intent in the cursor, so a restart or retry still asks for the same model. */
function keepIntent(session: ReplacementSession, intent: ReplacementSelectionIntent): void {
  session.options.intendedModel = intent
  session.syncResumeCursor?.()
}

function pauseKeepingIntent(
  session: ReplacementSession,
  intent: ReplacementSelectionIntent,
  pause: AgentSessionOptionRejectedError
): never {
  session.options.replacementSend = undefined
  keepIntent(session, intent)
  throw pause
}

/** The owed model with this send's explicit picks over it: a model pick replaces the pair, an
 *  effort pick replaces only the effort (and the level a concrete owed id encodes). */
function replacementIntentFor(
  options: AcpStructuredOptions,
  requested: AgentSessionExecutionOptions | undefined
): ReplacementSelectionIntent | undefined {
  if (requested?.model) {
    return { model: requested.model, ...(requested.effort ? { effort: requested.effort } : {}) }
  }
  const owed = options.intendedModel ?? options.replacementIntent
  if (!owed) {
    // An effort alone is judged on the model running now, as an owed pair is (E1-E3): one the new
    // sign-in lacks pauses rather than being skipped for whatever effort the agent has. With no
    // running model known nothing is judged, so no pause is invented.
    const running = options.read().current.model
    return requested?.effort && running ? { model: running, effort: requested.effort } : undefined
  }
  const effort = requested?.effort ?? owed.effort
  return { model: owed.model, ...(effort ? { effort } : {}) }
}

/**
 * What this send asks the agent for on a replaced backend, judged on the live listing (a retry after
 * a pause is judged again). A model the listing proves gone pauses; one it lists is written; with no
 * listing the intent is written as is. Off a replaced backend the request is unchanged.
 */
/** A sign-in change replaced this session (its newest replacement), or one still owes a model: the
 *  chat keeps its model or pauses. Any other replacement (MCP servers changed) drops an unlisted model. */
export function judgesReplacement(
  options: Pick<AcpStructuredOptions, 'replacementReason' | 'intendedModel' | 'replacementIntent'>
): boolean {
  return (
    acpIsBackendReplacementReason(options.replacementReason) ||
    Boolean(options.intendedModel ?? options.replacementIntent)
  )
}

export function replacementSelectionRequest(
  session: ReplacementSession,
  requested: AgentSessionExecutionOptions | undefined
): AgentSessionExecutionOptions | undefined {
  const { options } = session
  options.replacementSend = undefined
  if (!judgesReplacement(options)) {
    return requested
  }
  const intent = replacementIntentFor(options, requested)
  if (!intent) {
    return requested
  }
  const listed = options.read().models
  const judged = judgeReplacementSelection(intent, listed, session.spec.dialect.levelModelId)
  if (judged.kind === 'unavailable') {
    pauseKeepingIntent(
      session,
      intent,
      replacementSelectionPause(judged.which, judged.label, judged.effortLabel)
    )
  }
  const written: ReplacementSelectionIntent =
    judged.kind === 'apply'
      ? { model: judged.model, ...(judged.effort ? { effort: judged.effort } : {}) }
      : intent
  options.replacementSend = {
    intent,
    written,
    owed: Boolean(options.intendedModel ?? options.replacementIntent),
    label: judged.kind === 'apply' ? judged.label : intent.model,
    ...(judged.kind === 'apply' && judged.effortLabel ? { effortLabel: judged.effortLabel } : {})
  }
  return {
    ...requested,
    model: written.model,
    ...(written.effort ? { effort: written.effort } : {})
  }
}

/**
 * The agent's own refusal of the written model or effort pauses like a listing that lacks it, with
 * its reset when it named one. Sign-in refusals keep their own handling.
 */
export function replacementWriteRefusal(
  session: ReplacementSession & {
    spec: { dialect: AcpDialect }
  },
  key: string,
  error: AcpAgentError,
  now: number
): AgentSessionOptionRejectedError | undefined {
  const send = session.options.replacementSend
  // Only a refusal: a sign-in refusal or a temporary provider answer keeps its own handling.
  if (
    !send ||
    (key !== 'model' && key !== 'effort') ||
    acpAuthenticationRequired(session.spec.dialect, error) ||
    temporaryAcpProviderAnswer(error)
  ) {
    return undefined
  }
  const resetsAt = session.spec.dialect.promptFailure?.(error, now)?.usageLimit?.resetsAt
  session.options.replacementSend = undefined
  keepIntent(session, send.intent)
  const effort = send.written.effort
  const effortLabel =
    send.effortLabel ??
    (effort ? effortLabelOf(session.options.read().models, undefined, effort) : undefined)
  // An effort refusal with no effort to name reads as the model's.
  return replacementSelectionPause(
    key === 'effort' && effortLabel ? 'effort' : 'model',
    send.label,
    effortLabel,
    resetsAt,
    providerDiagnostic(acpPromptErrorDetail(session.spec.dialect, error), 'person')
  )
}

/** An effort the replaced backend's complete list refuses: pause, never skip it. */
export function replacementEffortPause(
  session: ReplacementSession,
  effort: string
): AgentSessionOptionRejectedError {
  const send = session.options.replacementSend
  const listed = session.options.read().models
  const current = session.options.read().current.model
  const model = send?.label ?? listed.find(({ id }) => id === current)?.label ?? current ?? effort
  // Owed until a pick or a confirmed send, so a Retry (its card keeps no effort) pauses again
  // instead of running whatever effort the agent has now.
  const owed = send?.intent ?? (current ? { model: current, effort } : undefined)
  if (owed) {
    keepIntent(session, owed)
  }
  return replacementSelectionPause('effort', model, effortLabelOf(listed, undefined, effort))
}

/** A person's model or effort pick in the picker: the pick, not the owed model, is what runs. */
export function noteReplacementPick(session: ReplacementSession, key: string, value: string): void {
  const { options } = session
  const owed = options.intendedModel ?? options.replacementIntent
  if (!owed) {
    return
  }
  if (key === 'model') {
    options.replacementIntent = undefined
    options.intendedModel = null
  } else if (key === 'effort') {
    const next = { model: owed.model, effort: value }
    options.replacementIntent = next
    options.intendedModel = next
  } else {
    return
  }
  session.syncResumeCursor?.()
}

const SELECTION_TRANSITION_ITEM = 'selection-transition'

/** One row per replacement session, so sends and restarts update the same one. */
export function replacementSelectionRow(
  providerSessionId: string,
  model: string | null
): ProviderTimelineEvent {
  const fact = model
    ? agentSessionFailureFact('signInChangedModel', { selection: { which: 'model', model } })
    : agentSessionFailureFact('signInChangedModelUnconfirmed')
  return {
    type: 'item.update',
    item: `${SELECTION_TRANSITION_ITEM}:${providerSessionId}`,
    body: {
      kind: 'status',
      ...(model ? {} : { tone: 'warning' as const }),
      ...agentSessionFailureWords(fact, { surface: 'row' })
    },
    join: { thread: providerSessionId }
  }
}

type NoticeSession = ReplacementSession & {
  lane: {
    apply(events: ProviderTimelineEvent[]): void
    translator: { providerSessionId?: string }
  }
}

/** The running model as the chat lists it, or null when the agent reports none. */
function runningLabel(options: AcpStructuredOptions): string | null {
  const { models, current } = options.read()
  return current.model
    ? (models.find((model) => model.id === current.model)?.label ?? current.model)
    : null
}

/** Once per start that replaced the backend or still owed a model, not on every later send. The
 *  label is read only then, so a chat never replaced pays nothing more than this check. */
function noteTransition(session: NoticeSession, named: boolean): void {
  const providerSessionId = session.lane.translator.providerSessionId
  if (providerSessionId && session.options.replacementNotice) {
    session.options.replacementNotice = false
    const label = named ? runningLabel(session.options) : null
    session.lane.apply([replacementSelectionRow(providerSessionId, label)])
  }
}

/**
 * Before the prompt is admitted: what the agent runs now, read back. Another model or effort pauses;
 * no read-back proceeds with the honest line; a match names the model. True when this send's pair
 * was confirmed, so its dispatch may clear the kept intent.
 */
export function confirmReplacementSelection(session: NoticeSession): boolean {
  const { options } = session
  const send = options.replacementSend
  options.replacementSend = undefined
  if (!send) {
    // A replacement with nothing owed still says what it runs now.
    noteTransition(session, true)
    return false
  }
  const readBack = readBackReplacementSelection(
    send.written,
    options.read().current,
    session.spec.dialect.levelModelId
  )
  if (readBack.kind === 'mismatch') {
    pauseKeepingIntent(
      session,
      send.intent,
      replacementSelectionPause(
        readBack.which,
        send.label,
        send.effortLabel ??
          (send.written.effort
            ? effortLabelOf(options.read().models, undefined, send.written.effort)
            : undefined)
      )
    )
  }
  // Unconfirmed keeps only a model already owed; a settled chat's send never starts owing one.
  if (readBack.kind === 'unconfirmed' && send.owed) {
    keepIntent(session, send.intent)
  }
  noteTransition(session, readBack.kind === 'confirmed')
  return readBack.kind === 'confirmed'
}

/** The admitted dispatch: one the agent took after a confirmed read-back clears the kept intent. */
export async function settleReplacementDispatch<T extends { state: string }>(
  session: ReplacementSession,
  confirmed: boolean,
  dispatched: Promise<T>
): Promise<T> {
  const outcome = await dispatched
  if (confirmed && (outcome.state === 'accepted' || outcome.state === 'admitted')) {
    // Settled: nothing is owed any more, so a later effort pick cannot revive the old model.
    session.options.replacementIntent = undefined
    if (session.options.intendedModel) {
      session.options.intendedModel = null
      session.syncResumeCursor?.()
    }
  }
  return outcome
}
