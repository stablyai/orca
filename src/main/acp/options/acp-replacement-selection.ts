// After an agent's sign-in changed under a chat (a backend replacement), the chat keeps the model
// and effort it ran on, or pauses saying which is gone; it never silently takes the new default.

import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpAgentError } from '../transport/acp-errors'
import type { AcpStructuredOptions } from './acp-structured-options'
import type { AgentSessionSelectionPart } from '../../../shared/agent-session/failures/agent-session-selection'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'

/** What the chat should keep running: its saved pick, or the model it last ran on. */
export type ReplacementSelectionIntent = { model: string; effort?: string }

/** A concrete leveled id (`family-high`, `family:high`) as the listed family and its level. */
export type LevelModelId = (modelId: string) => { family: string; level: string } | null

type ListedModel = Pick<AgentSessionModelOption, 'id' | 'label' | 'efforts' | 'effortsKnown'>

export type ReplacementSelectionJudgement =
  /** Listed: write this listed model and effort, then read back. */
  | { kind: 'apply'; model: string; effort?: string; label: string }
  /** No inventory to judge by: write the intent as is, then read back. */
  | { kind: 'unknown' }
  /** The listing proves the part is not offered. */
  | { kind: 'unavailable'; which: AgentSessionSelectionPart; label: string; effort?: string }

/** Judged on the live listing: the model first, then its effort. A model the listing names itself
 *  is listed as is, never re-read as a leveled family. */
export function judgeReplacementSelection(
  intent: ReplacementSelectionIntent,
  listed: readonly ListedModel[],
  levelModelId: LevelModelId | undefined
): ReplacementSelectionJudgement {
  if (listed.length === 0) {
    return { kind: 'unknown' }
  }
  const direct = listed.find((model) => model.id === intent.model)
  const parsed = direct ? null : (levelModelId?.(intent.model) ?? null)
  const entry = direct ?? (parsed ? listed.find((model) => model.id === parsed.family) : undefined)
  if (!entry) {
    return {
      kind: 'unavailable',
      which: 'model',
      label: intent.model,
      ...(intent.effort ? { effort: intent.effort } : {})
    }
  }
  const effort = intent.effort ?? parsed?.level
  const offered = entry.efforts.map(({ value }) => value)
  // An effort list the agent did not report proves nothing; the read-back decides.
  if (effort === undefined || entry.effortsKnown === false || offered.length === 0) {
    return { kind: 'apply', model: entry.id, label: entry.label, ...(effort ? { effort } : {}) }
  }
  return offered.includes(effort)
    ? { kind: 'apply', model: entry.id, effort, label: entry.label }
    : { kind: 'unavailable', which: 'effort', label: entry.label, effort }
}

export type ReplacementReadBack =
  | { kind: 'confirmed' }
  | { kind: 'unconfirmed' }
  | { kind: 'mismatch'; which: AgentSessionSelectionPart }

/** The running model and effort, as the session reports them, against what was written. */
export function readBackReplacementSelection(
  expected: ReplacementSelectionIntent,
  current: { model?: string; effort?: string },
  levelModelId: LevelModelId | undefined
): ReplacementReadBack {
  if (!current.model) {
    return { kind: 'unconfirmed' }
  }
  const parsed = current.model === expected.model ? null : levelModelId?.(expected.model)
  const model = parsed ? parsed.family : expected.model
  const effort = expected.effort ?? parsed?.level
  if (current.model !== model) {
    return { kind: 'mismatch', which: 'model' }
  }
  if (effort === undefined) {
    return { kind: 'confirmed' }
  }
  if (current.effort === undefined) {
    return { kind: 'unconfirmed' }
  }
  return current.effort === effort ? { kind: 'confirmed' } : { kind: 'mismatch', which: 'effort' }
}

/** The pause, before the message reaches the agent: it stays in the chat for an explicit retry. */
export function replacementSelectionPause(
  which: AgentSessionSelectionPart,
  model: string,
  effort: string | undefined,
  resetsAt?: number
): AgentSessionOptionRejectedError {
  const fact = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
    selection: {
      which,
      model,
      ...(effort ? { effort } : {}),
      ...(resetsAt ? { resetsAt } : {})
    }
  })
  return new AgentSessionOptionRejectedError(
    `${which === 'effort' ? `${model} ${effort ?? ''} effort` : model} is not offered after the sign-in changed`,
    'optionRejected',
    fact
  )
}

type ReplacementSession = {
  options: AcpStructuredOptions
  spec: { dialect: Pick<AcpDialect, 'levelModelId'> }
  syncResumeCursor?: () => void
}

/** Pauses with the intent kept in the cursor, so a retry still asks for the same model. */
function pauseKeepingIntent(
  session: ReplacementSession,
  intent: ReplacementSelectionIntent,
  pause: AgentSessionOptionRejectedError
): never {
  session.options.intendedModel = intent
  session.options.replacementSend = undefined
  session.syncResumeCursor?.()
  throw pause
}

/**
 * What this send asks the agent for on a replaced backend, judged on the live listing (a retry after
 * a pause is judged again). A model the listing proves gone pauses; one it lists is written; with no
 * listing the intent is written as is. Off a replaced backend the request is unchanged.
 */
export function replacementSelectionRequest(
  session: ReplacementSession,
  requested: AgentSessionExecutionOptions | undefined
): AgentSessionExecutionOptions | undefined {
  const { options } = session
  options.replacementSend = undefined
  options.replacementConfirmed = false
  if (!options.replacedBackend) {
    return requested
  }
  const intent: ReplacementSelectionIntent | undefined = requested?.model
    ? { model: requested.model, ...(requested.effort ? { effort: requested.effort } : {}) }
    : (options.intendedModel ?? options.replacementIntent)
  if (!intent) {
    return requested
  }
  const judged = judgeReplacementSelection(
    intent,
    options.read().models,
    session.spec.dialect.levelModelId
  )
  if (judged.kind === 'unavailable') {
    pauseKeepingIntent(
      session,
      intent,
      replacementSelectionPause(judged.which, judged.label, judged.effort)
    )
  }
  const written: ReplacementSelectionIntent =
    judged.kind === 'apply'
      ? { model: judged.model, ...(judged.effort ? { effort: judged.effort } : {}) }
      : intent
  options.replacementSend = { intent, written }
  return {
    ...requested,
    model: written.model,
    ...(written.effort ? { effort: written.effort } : {})
  }
}

/** A refusal of the written model or effort that names when it resets: pause with that time. */
export function replacementWriteRefusal(
  session: ReplacementSession & {
    spec: { dialect: Pick<AcpDialect, 'promptFailure'> }
  },
  key: string,
  error: AcpAgentError,
  now: number
): AgentSessionOptionRejectedError | undefined {
  const send = session.options.replacementSend
  const resetsAt = send && session.spec.dialect.promptFailure?.(error, now)?.usageLimit?.resetsAt
  if (!send || !resetsAt || (key !== 'model' && key !== 'effort')) {
    return undefined
  }
  const which = key === 'effort' ? 'effort' : 'model'
  session.options.intendedModel = send.intent
  session.syncResumeCursor?.()
  return replacementSelectionPause(which, send.written.model, send.written.effort, resetsAt)
}

/** An effort the replaced backend's complete list refuses: pause, never skip it. */
export function replacementEffortPause(
  session: ReplacementSession,
  effort: string
): AgentSessionOptionRejectedError {
  const send = session.options.replacementSend
  const model = send?.written.model ?? session.options.read().current.model ?? effort
  if (send) {
    session.options.intendedModel = send.intent
    session.syncResumeCursor?.()
  }
  return replacementSelectionPause('effort', model, effort)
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

/**
 * Before the prompt is admitted: what the agent runs now, read back. Another model or effort pauses;
 * no read-back proceeds with the honest line; a match names the model and lets the dispatch clear
 * the kept intent.
 */
export function confirmReplacementSelection(
  session: ReplacementSession & {
    lane: {
      apply(events: ProviderTimelineEvent[]): void
      translator: { providerSessionId?: string }
    }
  }
): void {
  const { options } = session
  const send = options.replacementSend
  if (!send) {
    return
  }
  const current = options.read().current
  const readBack = readBackReplacementSelection(
    send.written,
    current,
    session.spec.dialect.levelModelId
  )
  if (readBack.kind === 'mismatch') {
    pauseKeepingIntent(
      session,
      send.intent,
      replacementSelectionPause(readBack.which, send.written.model, send.written.effort)
    )
  }
  const label =
    readBack.kind === 'confirmed'
      ? (options.read().models.find((model) => model.id === current.model)?.label ??
        current.model ??
        null)
      : null
  if (readBack.kind === 'unconfirmed') {
    options.intendedModel = send.intent
    session.syncResumeCursor?.()
  } else {
    options.replacementConfirmed = true
  }
  // Once per start that replaced the backend or still owed a model, not on every later send.
  const providerSessionId = session.lane.translator.providerSessionId
  if (providerSessionId && options.replacementNotice) {
    options.replacementNotice = false
    session.lane.apply([replacementSelectionRow(providerSessionId, label)])
  }
}

/** A dispatch the agent took after a confirmed read-back: the kept intent is no longer owed. */
export function settleReplacementSelection(session: ReplacementSession): void {
  const { options } = session
  if (options.replacementConfirmed && options.intendedModel) {
    options.intendedModel = null
    session.syncResumeCursor?.()
  }
  options.replacementConfirmed = false
}

/** The admitted dispatch, once it settles the kept intent after a confirmed read-back. */
export async function settleReplacementDispatch<T extends { state: string }>(
  session: ReplacementSession,
  dispatched: Promise<T>
): Promise<T> {
  const outcome = await dispatched
  if (outcome.state === 'accepted' || outcome.state === 'admitted') {
    settleReplacementSelection(session)
  }
  return outcome
}
