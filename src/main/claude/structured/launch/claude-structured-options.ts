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
  readClaudeSettingsFastMode
} from './claude-structured-session-options'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { decodeStructuredAgentSessionOptionValue } from '../../../../shared/agent-session/options/selection/structured-agent-session-option-codec'
import { withLegacyUltracodeEffortLifted } from '../../../../shared/agent-session/options/claude-ultracode-saved-options'

import { beginClaudeOptionMutation } from '../turns/claude-structured-execution-observations'
import {
  CLAUDE_APPLY_FLAG_SETTINGS_CONTROL,
  CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS
} from '../../cli-capabilities/claude-cli-flag-support'

const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

export function claudeEffortLevel(value: string) {
  return value === 'ultracode' ? 'xhigh' : EFFORT_LEVELS.find((level) => level === value)
}

const OPTION_ORDER = ['model', 'effort', 'ultracode', 'fastMode'] as const

/** An effort write without the switch leaves Ultracode: keep the chat's pick, else Claude's report. */
function claudeKeepsUltracode(session: ClaudeSession): boolean {
  const held = session.options.get('ultracode')
  if (held !== undefined) {
    return held === 'true'
  }
  if (session.legacyUltracodePreset) {
    return false
  }
  return (
    (session.ultracodeControlIntent ??
      session.reportedOptions.ultracode ??
      session.appliedOptions?.ultracode) === true
  )
}

/** Older clients pick Ultracode as an effort, which runs XHigh with the switch on. */
export function claudeAppliedEffort(session: ClaudeSession, value: string): boolean {
  return value === 'ultracode'
    ? session.appliedInputOptions.get('effort') === 'xhigh' &&
        session.appliedInputOptions.get('ultracode') === 'true'
    : !session.legacyUltracodePreset && session.appliedInputOptions.get('effort') === value
}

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
  const restored = options && withLegacyUltracodeEffortLifted(options)
  return new Map(
    OPTION_ORDER.flatMap((key) => {
      const value = restored?.[key]
      return value ? [[key, value] as const] : []
    })
  )
}

const CLAUDE_STRUCTURED_OPTION_KEYS = new Set<string>([...OPTION_ORDER, 'interactionMode'])

export function isClaudeStructuredOptionKey(key: string): boolean {
  return CLAUDE_STRUCTURED_OPTION_KEYS.has(key)
}

/** Native writers can replace more than their named input; uncertain writes retire that proof. */
export function beginClaudeInputWrite(session: ClaudeSession, key: string, value?: string): number {
  const affected =
    key === 'model' || (key === 'fastMode' && value === 'true')
      ? ['model', 'effort', 'ultracode', 'fastMode']
      : [key]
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

/** A client's write to a live session. */
export function setClaudeStructuredSessionOption(
  session: ClaudeSession,
  input: { key: string; value: string },
  timeoutMs: number | undefined
): Promise<Readonly<Record<string, string>>> {
  return setClaudeStructuredOption(session, input, timeoutMs)
}

export async function setClaudeStructuredOption(
  session: ClaudeSession,
  input: { key: string; value: string },
  timeoutMs: number | undefined
): Promise<Readonly<Record<string, string>>> {
  const fastMode =
    input.key === 'fastMode'
      ? decodeStructuredAgentSessionOptionValue('fastMode', input.value)
      : null
  const ultracode =
    input.key === 'ultracode'
      ? decodeStructuredAgentSessionOptionValue('ultracode', input.value)
      : null
  const effort = claudeEffortLevel(input.value)
  if (input.key === 'effort' && effort === undefined) {
    throw new ClaudeEffortValidationError()
  }
  if (
    (input.key === 'effort' || input.key === 'fastMode' || input.key === 'ultracode') &&
    !(await claudeTakesFlagSettings(session))
  ) {
    throw new AgentSessionOptionRejectedError(
      'this Claude Code version cannot change effort, Ultracode or Fast mode in a running chat; update Claude Code'
    )
  }
  const keepsUltracode =
    input.key === 'effort' && (input.value === 'ultracode' || claudeKeepsUltracode(session))
  const effortUltracode = keepsUltracode
    ? true
    : input.key === 'effort' && session.legacyUltracodePreset
      ? false
      : undefined
  const apply =
    input.key === 'model'
      ? () => session.connection.setModel(input.value, { timeoutMs })
      : input.key === 'effort' && effort !== undefined
        ? () =>
            session.connection.applyFlagSettings(
              {
                effortLevel: effort,
                ...(effortUltracode !== undefined ? { ultracode: effortUltracode } : {})
              },
              { timeoutMs }
            )
        : input.key === 'fastMode' && typeof fastMode === 'boolean'
          ? () => session.connection.applyFlagSettings({ fastMode }, { timeoutMs })
          : input.key === 'ultracode' && typeof ultracode === 'boolean'
            ? () => session.connection.applyFlagSettings({ ultracode }, { timeoutMs })
            : null
  if (!apply) {
    throw new AgentSessionOptionRejectedError(
      `claude stream-json has no session option named ${input.key}`
    )
  }
  if (input.key === 'fastMode') {
    if (typeof fastMode !== 'boolean') {
      throw new AgentSessionOptionRejectedError('claude fast mode must be encoded as true or false')
    }
  }
  const mutationSequence = beginClaudeInputWrite(session, input.key, input.value)
  // Read with the fence bump, so a write that lands after an earlier one's bookkeeping compares against it.
  const held = session.options.get(input.key)
  // Effort holds its level, never the Ultracode name older clients pick.
  const value = input.key === 'effort' && effort !== undefined ? effort : input.value
  // A lost acknowledgement can leave the enable running until a later write replaces its intent.
  if (input.key === 'ultracode') {
    session.options.set('ultracode', input.value)
    delete session.legacyUltracodePreset
    delete session.ultracodeControlIntent
  } else if (effortUltracode !== undefined) {
    session.appliedInputOptions.delete('ultracode')
    session.confirmedOptions.delete('ultracode')
    session.ultracodeControlIntent = effortUltracode
    if (input.value === 'ultracode') {
      session.options.delete('ultracode')
    }
  }
  try {
    await apply()
    if (mutationSequence === session.optionMutationSequence) {
      session.appliedInputOptions.set(input.key, value)
      if (effortUltracode !== undefined) {
        session.appliedInputOptions.set('ultracode', String(effortUltracode))
      }
    }
    // Notify the translator even if a newer write superseded this applied control.
    if (input.key === 'model' && input.value !== held) {
      session.translator?.modelMayHaveChanged()
    }
    if (input.key === 'model') {
      session.translator?.modelWritten(input.value)
      delete session.modelFallback
    }
  } catch (error) {
    if (error instanceof ClaudeControlRequestError) {
      throw new AgentSessionOptionRejectedError(error)
    }
    throw error
  } finally {
    finishClaudeInputWrite(session, mutationSequence)
  }
  if (mutationSequence === session.optionMutationSequence) {
    session.options.set(input.key, value)
    if (input.key === 'effort' && input.value === 'ultracode') {
      session.legacyUltracodePreset = true
      delete session.ultracodeControlIntent
    } else if (input.key === 'effort') {
      delete session.legacyUltracodePreset
    }
    session.confirmedOptions.delete(input.key)
    if (input.key === 'model') {
      session.confirmedOptions.delete('effort')
      session.confirmedOptions.delete('fastMode')
      session.confirmedOptions.delete('ultracode')
    }
    void confirmClaudeOption(session, { ...input, value }, mutationSequence, timeoutMs).catch(
      () => {}
    )
  }
  return Object.fromEntries(session.options)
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
    input.key === 'fastMode' ||
    input.key === 'ultracode'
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
  if (input.key === 'effort' || input.key === 'ultracode') {
    observeClaudeSettingsUltracode(session, settings)
  }
  if (input.key === 'effort') {
    observeClaudeSettingsEffort(session, settings)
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
