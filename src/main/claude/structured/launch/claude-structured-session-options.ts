import type { AgentSessionFastModeState } from '#shared/agent-session/agent-session-wire'
import {
  currentModelIsDefaulted,
  listedModels,
  seedModels,
  text
} from './claude-structured-model-catalog'
import type { ClaudeSession } from '../claude-structured-session-state'
import {
  structuredAgentSessionOptionModels,
  type StructuredAgentSessionLiveOptions
} from '../../../native-chat/agent-session-wire/options/structured-agent-session-option-models'
import { wireClaudeModels } from './claude-structured-catalog-listing'
import { decodeStructuredAgentSessionOptionValue } from '#shared/agent-session/options/selection/structured-agent-session-option-codec'
import { asPlainRecord } from '#shared/validation/plain-record'

export function claudeObservedEffort(
  effort: string | null | undefined,
  ultracode: unknown
): string | null {
  return ultracode === true && effort === 'xhigh' ? 'ultracode' : (effort ?? null)
}

/** Applied effort includes native overrides; only older CLIs need the settings fallback. */
function claudeSettingsEffortFacts(settings: unknown): {
  raw: string | null | undefined
  observed: string | null | undefined
} {
  const root = asPlainRecord(settings)
  const applied = asPlainRecord(root?.applied)
  const raw = applied?.effort === null ? null : (text(applied?.effort) ?? undefined)
  const legacy =
    root !== null &&
    (!Object.hasOwn(root, 'applied') || (applied !== null && !Object.hasOwn(applied, 'effort')))
  const effort = legacy ? (text(asPlainRecord(root?.effective)?.effortLevel) ?? undefined) : raw
  return {
    raw,
    observed: effort === undefined ? undefined : claudeObservedEffort(effort, applied?.ultracode)
  }
}

/** Call after `observeClaudeSettingsApplied`, whose Ultracode this confirms. */
export function observeClaudeSettingsUltracode(session: ClaudeSession): void {
  const held = session.options.get('ultracode')
  if (held !== undefined && held === String(session.appliedOptions?.ultracode)) {
    session.confirmedOptions.add('ultracode')
  } else {
    session.confirmedOptions.delete('ultracode')
  }
}

export function observeClaudeSettingsEffort(
  session: ClaudeSession,
  settings: unknown
): string | null | undefined {
  const facts = claudeSettingsEffortFacts(settings)
  // A chat that holds Ultracode apart holds a plain level.
  const effort = session.options.has('ultracode') ? facts.raw : facts.observed
  if (effort === null) {
    delete session.reportedOptions.effort
  } else if (effort !== undefined) {
    session.reportedOptions.effort = effort
  }
  const held = session.options.get('effort')
  // Native defaults stay observations; only a matching held input is corroborated.
  if (held === undefined || (effort !== undefined && effort !== held)) {
    session.confirmedOptions.delete('effort')
  } else if (effort !== undefined) {
    session.confirmedOptions.add('effort')
  }
  return effort
}

/** CLI resolution of env, settings and defaults; null effort sends none, and older CLIs omit the block. */
export function readClaudeSettingsApplied(
  settings: unknown
): NonNullable<ClaudeSession['appliedOptions']> | null {
  const applied = asPlainRecord(asPlainRecord(settings)?.applied)
  if (!applied) {
    return null
  }
  const model = text(applied.model)
  const effort = claudeSettingsEffortFacts(settings).raw
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(typeof applied.ultracode === 'boolean' ? { ultracode: applied.ultracode } : {})
  }
}

export function observeClaudeSettingsApplied(session: ClaudeSession, settings: unknown): void {
  const applied = readClaudeSettingsApplied(settings)
  if (applied) {
    session.appliedOptions = applied
  } else {
    delete session.appliedOptions
  }
}

export function readClaudeSettingsFastMode(settings: unknown): boolean | null {
  const value = asPlainRecord(asPlainRecord(settings)?.effective)?.fastMode
  return typeof value === 'boolean' ? value : null
}

export function readClaudeSettingsFastModePerSessionOptIn(settings: unknown): boolean | null {
  const value = asPlainRecord(asPlainRecord(settings)?.effective)?.fastModePerSessionOptIn
  return typeof value === 'boolean' ? value : null
}

const FAST_MODE_STATES: readonly AgentSessionFastModeState[] = ['off', 'cooldown', 'on']

export function readClaudeFastModeFacts(value: unknown): {
  state?: AgentSessionFastModeState
} {
  const state = text(asPlainRecord(value)?.fast_mode_state)
  const matched = FAST_MODE_STATES.find((entry) => entry === state)
  return matched ? { state: matched } : {}
}

export function observeClaudeFastModeFacts(session: ClaudeSession, value: unknown): void {
  const facts = readClaudeFastModeFacts(value)
  if (facts.state) {
    session.fastModeState = facts.state
  }
}

/** Prefer fresh reports, then held options, older reports and applied values; never catalog defaults. */
export function readClaudeCurrentModel(session: ClaudeSession): {
  id: string | undefined
  confirmed: boolean
} {
  const confirmed =
    session.reportedModelMutation === session.optionMutationSequence &&
    session.reportedOptions.model !== undefined
  return {
    id: confirmed
      ? session.reportedOptions.model
      : (session.options.get('model') ??
        session.reportedOptions.model ??
        session.appliedOptions?.model),
    confirmed
  }
}

function decodedFastMode(session: ClaudeSession): boolean | undefined {
  const encoded = session.options.get('fastMode')
  if (encoded === undefined) {
    return undefined
  }
  const decoded = decodeStructuredAgentSessionOptionValue('fastMode', encoded)
  return typeof decoded === 'boolean' ? decoded : undefined
}

export async function readClaudeStructuredSessionOptions(
  session: ClaudeSession,
  _timeoutMs?: number
): Promise<StructuredAgentSessionLiveOptions> {
  return claudeStructuredSessionOptionsFrom(session, null)
}

/** Native turn completion owns optional settings observations, independently of user actions. */
export async function refreshClaudeStructuredSessionOptions(
  session: ClaudeSession,
  timeoutMs: number | undefined,
  current: () => boolean,
  report: (options: StructuredAgentSessionLiveOptions) => void,
  /** Runs before the answer is recorded; it may count as a write of its own. */
  onSettings?: (settings: unknown) => void
): Promise<void> {
  const sequence = session.optionMutationSequence
  const token = { pending: session.settingsObservation?.pending ?? false }
  session.settingsObservation = token
  const connection = session.connection
  const settings = await connection.getSettings({ timeoutMs }).catch(() => null)
  if (
    !current() ||
    connection.closed ||
    token.pending ||
    session.settingsObservation !== token ||
    sequence !== session.optionMutationSequence
  ) {
    return
  }
  onSettings?.(settings)
  observeClaudeSettingsReadback(session, settings, session.optionMutationSequence)
  report(claudeStructuredSessionOptionsFrom(session, null))
}

function observeClaudeSettingsReadback(
  session: ClaudeSession,
  settings: unknown,
  readMutationSequence: number
): void {
  if (settings !== null && readMutationSequence === session.optionMutationSequence) {
    observeClaudeSettingsEffort(session, settings)
    const fastMode = readClaudeSettingsFastMode(settings)
    const perSessionOptIn = readClaudeSettingsFastModePerSessionOptIn(settings)
    observeClaudeSettingsApplied(session, settings)
    observeClaudeSettingsUltracode(session)
    if (fastMode !== null) {
      session.reportedOptions.fastMode = fastMode
      if (decodedFastMode(session) !== undefined) {
        session.options.set('fastMode', String(fastMode))
      }
      session.confirmedOptions.add('fastMode')
    }
    if (perSessionOptIn !== null) {
      session.fastModePerSessionOptIn = perSessionOptIn
    }
  }
}

/** Effort and Fast change through a control this CLI never answers. */
const CLAUDE_CLI_UPDATE_REQUIRED = { supported: false, reason: 'cli-update-required' }

/** A picked model replaces the fallback in every report, before the turn that applies it. */
export function claudeShownFallbackModel(session: ClaudeSession): string | undefined {
  return session.modelFallback?.picked ? undefined : session.modelFallback?.model
}

/** Reuse the initialize catalog and held options without another CLI request. */
export function claudeStructuredSessionOptionsFrom(
  session: ClaudeSession,
  catalog: unknown[] | null
): StructuredAgentSessionLiveOptions {
  const discovered = listedModels(catalog ? { models: catalog } : null)
  const listed = discovered.length > 0 ? discovered : seedModels()
  const current = readClaudeCurrentModel(session)
  const model = current.id === 'default' ? undefined : current.id
  const models = structuredAgentSessionOptionModels('claude', listed, model, (row) => ({
    ...row,
    resolvedModel: null
  }))
  const changesLive = session.flagSettingsControl !== 'unsupported'
  const effort =
    session.options.get('effort') ??
    session.reportedOptions.effort ??
    claudeObservedEffort(session.appliedOptions?.effort, session.appliedOptions?.ultracode)
  const heldUltracode = session.options.get('ultracode')
  const ultracode =
    heldUltracode === undefined
      ? session.options.get('effort') === 'ultracode' || session.appliedOptions?.ultracode
      : heldUltracode === 'true'
  const desiredFastMode = decodedFastMode(session)
  // Frames can report Fast before settings do; cooldown throttles routing but preserves the preference.
  const fastMode =
    desiredFastMode ??
    session.reportedOptions.fastMode ??
    (session.fastModeState === undefined ? undefined : session.fastModeState !== 'off')
  const confirmed = [
    ...(current.confirmed ? ['model'] : []),
    ...(effort && session.confirmedOptions.has('effort') ? ['effort'] : []),
    ...(session.confirmedOptions.has('ultracode') ? ['ultracode'] : []),
    ...(fastMode !== undefined &&
    (session.confirmedOptions.has('fastMode') || !session.options.has('fastMode'))
      ? ['fastMode']
      : [])
  ]
  return {
    models: wireClaudeModels(models),
    ...(changesLive ? {} : { fastModeSupport: CLAUDE_CLI_UPDATE_REQUIRED }),
    ...(changesLive ? {} : { effortFixed: true as const }),
    current: {
      model,
      reportedPermissionMode: session.reportedOptions.reportedPermissionMode,
      fallbackModel: claudeShownFallbackModel(session),
      ...(effort ? { effort } : {}),
      ...(ultracode !== undefined ? { ultracode } : {}),
      ...(fastMode !== undefined ? { fastMode } : {}),
      ...(session.fastModeState ? { fastModeState: session.fastModeState } : {}),
      ...(confirmed.length > 0 ? { confirmed } : {}),
      ...(currentModelIsDefaulted(current.id) ? { defaulted: ['model'] as const } : {})
    }
  }
}
