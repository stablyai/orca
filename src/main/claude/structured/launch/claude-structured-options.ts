import { ClaudeControlRequestError } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import {
  AgentSessionOptionRejectedError,
  ClaudeEffortValidationError
} from '../../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import {
  observeClaudeSettingsApplied,
  observeClaudeSettingsEffort,
  observeClaudeSettingsUltracode,
  readClaudeSettingsApplied,
  readClaudeSettingsFastMode
} from './claude-structured-session-options'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { decodeStructuredAgentSessionOptionValue } from '#shared/agent-session/options/selection/structured-agent-session-option-codec'

import { beginClaudeOptionMutation } from '../turns/claude-structured-execution-observations'
import {
  CLAUDE_APPLY_FLAG_SETTINGS_CONTROL,
  CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
  CLAUDE_ULTRACODE_ANY_LEVEL
} from '../../cli-capabilities/claude-cli-flag-support'

/** Claude answers within milliseconds; past this the old report is withdrawn unanswered. */
const MODEL_SWITCH_READ_TIMEOUT_MS = 1_000

const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

export function claudeEffortLevel(value: string) {
  return value === 'ultracode' ? 'xhigh' : EFFORT_LEVELS.find((level) => level === value)
}

/** False once the CLI's version proves Ultracode still replaces the level, so only the old effort sets it. */
export async function claudeKeepsLevelUnderUltracode(
  session: Pick<ClaudeSession, 'cliFlag'>
): Promise<boolean> {
  const fact = await session.cliFlag?.(
    CLAUDE_ULTRACODE_ANY_LEVEL,
    CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
    false
  )
  return fact !== 'unsupported'
}

/** What a level write says about Ultracode. Claude leaves it on when a level it already runs at arrives
 *  alone, so a known setting goes along; an `ultracode` effort is how older clients turn it on. */
function ultracodeBesideEffort(
  session: ClaudeSession,
  value: string,
  keepsLevel: boolean
): { ultracode?: boolean } {
  const own = keepsLevel ? session.options.get('ultracode') : undefined
  if (own !== undefined) {
    return { ultracode: own === 'true' }
  }
  const on = value === 'ultracode'
  const leaves =
    session.options.get('effort') === 'ultracode' ||
    session.appliedInputOptions.get('effort') === 'ultracode'
  if (on || leaves) {
    return { ultracode: on }
  }
  // Turned on outside this chat's own choices: a new level alone would turn it off.
  return keepsLevel && session.appliedOptions?.ultracode ? { ultracode: true } : {}
}

const OPTION_ORDER = ['model', 'effort', 'ultracode', 'fastMode'] as const

/** A fallback approval mode is dropped only by reopening for a newly picked model (only an approved plan
 *  changes the live mode). Compares with what Orca itself launched, so the reopened child never matches again. */
export function claudeModelTransitionRestart(
  sessions: ReadonlyMap<string, ClaudeSession>
): NonNullable<StructuredAgentSessionAdapter['requiresModelTransitionRestart']> {
  return (input) => {
    const session = sessions.get(input.sessionId)
    const model = input.executionOptions?.model
    const opened = session?.firstRootInit?.permissionMode
    const requested = session?.launchIntent?.permissionMode
    // A kept agent takes a model pick live (set_model); it is never replaced for one.
    return Boolean(
      session?.fence === input.fence &&
      !keptClaudeAgentRelay(session.connection) &&
      model !== undefined &&
      model !== session.launchIntent?.model &&
      requested !== undefined &&
      opened !== undefined &&
      opened !== null &&
      opened !== requested
    )
  }
}

export function restoredClaudeStructuredSessionOptions(
  options: Readonly<Record<string, string>> | undefined
): Map<string, string> {
  return new Map(
    OPTION_ORDER.flatMap((key) => {
      const value = options?.[key]
      return value ? [[key, value] as const] : []
    })
  )
}

/** Native writers can replace more than their named input; uncertain writes retire that proof. */
export function beginClaudeInputWrite(session: ClaudeSession, key: string, value?: string): number {
  const affected =
    key === 'model' ? OPTION_ORDER : key === 'fastMode' && value === 'true' ? OPTION_ORDER : [key]
  for (const input of affected) {
    session.appliedInputOptions.delete(input)
    session.confirmedOptions.delete(input)
  }
  const sequence = beginClaudeOptionMutation(session, key)
  session.settingsObservation = { pending: true }
  return sequence
}

export function finishClaudeInputWrite(session: ClaudeSession, sequence: number): void {
  if (sequence === session.optionMutationSequence) {
    delete session.settingsObservation
  }
}

/** False only once the CLI's version proves it never answers the control; unknown CLIs are tried. */
export async function claudeTakesFlagSettings(
  session: Pick<ClaudeSession, 'cliFlag' | 'flagSettingsControl'>
): Promise<boolean> {
  if (session.cliFlag && (session.flagSettingsControl ?? 'unknown') === 'unknown') {
    session.flagSettingsControl = await session.cliFlag(
      CLAUDE_APPLY_FLAG_SETTINGS_CONTROL,
      CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
      false
    )
  }
  return session.flagSettingsControl !== 'unsupported'
}

/** A model pick, even of the unchanged saved value, asks Claude to leave its fallback at the next turn. */
export function noteClaudeModelPick(
  sessions: ReadonlyMap<string, ClaudeSession>,
  { sessionId, fence }: { sessionId: string; fence: number },
  emit: (session: ClaudeSession, event: ClaudeStructuredSessionEvent) => void
): void {
  const session = sessions.get(sessionId)
  if (session?.fence === fence) {
    session.modelPicks = (session.modelPicks ?? 0) + 1
  }
  if (session?.fence === fence && (session.modelCommand || session.commandedModel)) {
    // The pick is written even if unchanged: the command moved Claude off the last written model.
    delete session.modelCommand
    delete session.commandedModel
    session.appliedInputOptions.delete('model')
  }
  if (session?.fence !== fence || !session.modelFallback || session.modelFallback.picked) {
    return
  }
  session.modelFallback = { ...session.modelFallback, picked: true }
  emit(session, {
    type: 'options-reported',
    sessionId,
    fence,
    acquisitionGeneration: session.acquisitionGeneration,
    reportedOptions: { fallbackModel: undefined }
  })
}

/** Tells the host that an accepted switch changed the model Claude reports. */
export function claudeModelSwitchReport(
  sessions: ReadonlyMap<string, ClaudeSession>,
  sessionId: string,
  emit: (session: ClaudeSession, event: ClaudeStructuredSessionEvent) => void
): () => void {
  const session = sessions.get(sessionId)
  return () => {
    if (
      !session ||
      sessions.get(sessionId) !== session ||
      session.connection.closed ||
      session.closeFinalization
    ) {
      return
    }
    emit(session, {
      type: 'options-reported',
      sessionId,
      fence: session.fence,
      acquisitionGeneration: session.acquisitionGeneration,
      reportedOptions: {},
      reportedModel: session.modelEvidence.value
    })
  }
}

/** A client's write to a live session. */
export function setClaudeStructuredSessionOption(
  session: ClaudeSession,
  input: { key: string; value: string },
  timeoutMs: number | undefined,
  onModelSwitched?: () => void
): Promise<Readonly<Record<string, string>>> {
  return setClaudeStructuredOption(session, input, timeoutMs, onModelSwitched)
}

export async function setClaudeStructuredOption(
  session: ClaudeSession,
  input: { key: string; value: string },
  timeoutMs: number | undefined,
  onModelSwitched?: () => void
): Promise<Readonly<Record<string, string>>> {
  const fastMode =
    input.key === 'fastMode'
      ? decodeStructuredAgentSessionOptionValue('fastMode', input.value)
      : null
  const effort = claudeEffortLevel(input.value)
  const ultracode =
    input.key === 'ultracode'
      ? decodeStructuredAgentSessionOptionValue('ultracode', input.value)
      : null
  if (input.key === 'effort' && effort === undefined) {
    throw new ClaudeEffortValidationError()
  }
  if (
    (input.key === 'effort' || input.key === 'ultracode' || input.key === 'fastMode') &&
    !(await claudeTakesFlagSettings(session))
  ) {
    throw new AgentSessionOptionRejectedError(
      'this Claude Code version cannot change effort or Fast mode in a running chat; update Claude Code'
    )
  }
  const keepsLevel = input.key !== 'effort' || (await claudeKeepsLevelUnderUltracode(session))
  // Read before the write retires the evidence it rests on.
  const beside =
    input.key === 'effort' ? ultracodeBesideEffort(session, input.value, keepsLevel) : {}
  const apply =
    input.key === 'model'
      ? () => session.connection.setModel(input.value, { timeoutMs })
      : input.key === 'effort' && effort !== undefined
        ? () =>
            session.connection.applyFlagSettings({ effortLevel: effort, ...beside }, { timeoutMs })
        : typeof ultracode === 'boolean'
          ? () => session.connection.applyFlagSettings({ ultracode }, { timeoutMs })
          : input.key === 'fastMode' && typeof fastMode === 'boolean'
            ? () => session.connection.applyFlagSettings({ fastMode }, { timeoutMs })
            : null
  if (!apply) {
    throw new AgentSessionOptionRejectedError(
      `claude stream-json has no session option named ${input.key}`
    )
  }
  if (input.key === 'fastMode' && typeof fastMode !== 'boolean') {
    throw new AgentSessionOptionRejectedError('claude fast mode must be encoded as true or false')
  }
  const mutationSequence = beginClaudeInputWrite(session, input.key, input.value)
  // Read with the fence bump, so a write that lands after an earlier one's bookkeeping compares against it.
  const held = session.options.get(input.key)
  if (ultracode === true || (input.key === 'effort' && input.value === 'ultracode')) {
    // A lost acknowledgement can leave our enable running; retain intent until an exit acknowledges.
    session.options.set(input.key, input.value)
  }
  try {
    await apply()
    if (mutationSequence === session.optionMutationSequence) {
      session.appliedInputOptions.set(input.key, input.value)
      if (session.appliedOptions) {
        session.appliedOptions = { ...session.appliedOptions, ...beside }
      }
    }
    // Notify the translator even if a newer write superseded this applied control.
    if (input.key === 'model' && input.value !== held) {
      session.translator?.modelMayHaveChanged()
    }
    if (input.key === 'model') {
      session.translator?.modelWritten(input.value)
      delete session.modelFallback
      delete session.modelCommand
      if (session.commandedModel?.model !== input.value) {
        delete session.commandedModel
      }
      void settleClaudeModelSwitch(session, input.value, onModelSwitched).catch(() => {})
    }
  } catch (error) {
    if (error instanceof ClaudeControlRequestError) {
      throw new AgentSessionOptionRejectedError(
        error,
        'optionRejected',
        input.key === 'model'
          ? session.translator?.refusedModel(error.message, input.value)
          : undefined
      )
    }
    throw error
  } finally {
    finishClaudeInputWrite(session, mutationSequence)
  }
  if (mutationSequence === session.optionMutationSequence) {
    session.options.set(input.key, input.value)
    session.confirmedOptions.delete(input.key)
    if (input.key === 'model') {
      session.confirmedOptions.delete('effort')
      session.confirmedOptions.delete('ultracode')
      session.confirmedOptions.delete('fastMode')
    }
    void confirmClaudeOption(session, input, mutationSequence, timeoutMs).catch(() => {})
  }
  return Object.fromEntries(session.options)
}

/** Claude's settings name the model a pick resolves to, which its next init repeats; the catalog
 *  lacks some names Claude accepts, such as `opus[1m]`. No answer withdraws the last report. */
async function settleClaudeModelSwitch(
  session: ClaudeSession,
  picked: string,
  onModelSwitched?: () => void
): Promise<void> {
  const current = Symbol('model switch')
  session.modelSwitch = current
  // Begun after the accept: a frame Claude sent before it named the model it was leaving.
  const switched = session.modelEvidence.beginSwitch()
  const settings =
    picked === session.modelEvidence.value
      ? null
      : await session.connection
          .getSettings({ timeoutMs: MODEL_SWITCH_READ_TIMEOUT_MS })
          .catch(() => null)
  if (
    session.modelSwitch === current &&
    switched(picked, readClaudeSettingsApplied(settings)?.model)
  ) {
    onModelSwitched?.()
  }
}

async function confirmClaudeOption(
  session: ClaudeSession,
  input: { key: string; value: string },
  mutationSequence: number,
  timeoutMs: number | undefined
): Promise<void> {
  const token = { pending: false }
  session.settingsObservation = token
  const settings =
    (input.key === 'effort' && input.value !== 'max') ||
    input.key === 'ultracode' ||
    input.key === 'fastMode'
      ? await session.connection.getSettings({ timeoutMs }).catch(() => null)
      : null
  if (
    session.connection.closed ||
    session.settingsObservation !== token ||
    mutationSequence !== session.optionMutationSequence ||
    settings === null
  ) {
    return
  }
  observeClaudeSettingsApplied(session, settings)
  if (input.key === 'effort') {
    observeClaudeSettingsEffort(session, settings)
  } else if (input.key === 'ultracode') {
    observeClaudeSettingsUltracode(session)
  } else if (input.key === 'fastMode') {
    const adopted = readClaudeSettingsFastMode(settings)
    if (typeof adopted === 'boolean') {
      session.reportedOptions.fastMode = adopted
    }
    if (
      adopted !== null &&
      adopted === decodeStructuredAgentSessionOptionValue('fastMode', input.value)
    ) {
      session.confirmedOptions.add('fastMode')
    }
  }
}
