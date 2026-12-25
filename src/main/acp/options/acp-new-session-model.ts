import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { ModelInfo } from '../generated/acp-protocol.generated'
import type { AcpConversationBackend } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { AcpAuthRequiredError, isAcpAuthenticateFailure } from '../transport/acp-errors'
import { type AcpOptionWriteBound, writeAcpSessionOption } from './acp-session-option-write'
import { matchesGroupedResume } from './acp-model-menu'
import type { AcpStructuredOptions } from './acp-structured-options'

// The model a new session starts on, before the chat's first turn.
type AcpNewSessionModelInput = {
  launch: AcpStructuredLaunch
  connection: AcpStructuredConnection
  options: AcpStructuredOptions
  acquire?: { options?: Readonly<Record<string, string>> }
  deps: Pick<AcpStructuredSessionAdapterDeps, 'logger'>
  signal: AbortSignal
}

function isHandshakePassthroughError(
  error: unknown,
  connection: Pick<AcpStructuredConnection, 'exited' | 'closed'>,
  signal: AbortSignal
): boolean {
  return (
    signal.aborted ||
    connection.exited ||
    connection.closed ||
    error instanceof AcpAuthRequiredError ||
    isAcpAuthenticateFailure(error)
  )
}

export async function restoreReplacementModel(
  { launch, connection, options, acquire, signal }: AcpNewSessionModelInput,
  backend: AcpConversationBackend,
  write: (key: 'model' | 'effort', value: string) => Promise<unknown>
): Promise<string | undefined> {
  const { model: pinnedModel, effort: pinnedEffort } =
    acquire?.options ?? launch.intendedOptions ?? {}
  const recorded = backend.recordedModel?.(launch.resume?.cursor)
  const raw = pinnedModel ?? recorded
  if (!raw) {
    return undefined
  }
  const listed = options.read().models
  const intended =
    !pinnedModel && pinnedEffort && !listed.some((model) => model.id === raw)
      ? (backend.recordedModel?.(launch.resume?.cursor, pinnedEffort) ?? raw)
      : raw
  const split = launch.spec.dialect.listedSelection?.(
    { model: intended, ...(pinnedEffort ? { effort: pinnedEffort } : {}) },
    listed
  )
  const grouped =
    split || listed.some((row) => row.id === intended)
      ? null
      : options.groupedResumeSelection(intended)
  const targetModel = split?.model ?? grouped?.model ?? intended
  const targetEffort = split?.effort ?? pinnedEffort ?? grouped?.effort
  const entry = listed.find((model) => model.id === targetModel)
  const label =
    entry && targetEffort ? `${entry.label} (${targetEffort})` : (entry?.label ?? intended)
  const lacksModel = !entry && listed.length > 0
  const unavailable = (cause?: unknown) =>
    new AgentSessionStartFailure(
      cause ?? new Error(`${launch.spec.agent} could not use ${label}`),
      'never',
      agentSessionFailureFact('modelUnavailable', {
        detail: providerDiagnostic(label, 'log'),
        ...(lacksModel ? { modelConfirmedGone: true as const } : {})
      })
    )
  if (!entry) {
    throw unavailable()
  }
  const listedRefusesEffort =
    targetEffort !== undefined &&
    entry.effortsKnown !== false &&
    entry.efforts.length > 0 &&
    !entry.efforts.some((effort) => effort.value === targetEffort)
  const apply = async (key: 'model' | 'effort', value: string) => {
    try {
      await write(key, value)
    } catch (error) {
      throw isHandshakePassthroughError(error, connection, signal) ? error : unavailable(error)
    }
    if (options.read().current[key] !== value) {
      throw unavailable()
    }
  }
  if (options.read().current.model !== targetModel) {
    await apply('model', targetModel)
  }
  if (targetEffort !== undefined) {
    // The switched model's live menu decides; the listed efforts only stand in without one.
    const offered = options.offersEffort(targetEffort)
    if (options.refusesEffort(targetEffort) || (!offered && listedRefusesEffort)) {
      throw unavailable()
    }
    if (offered && options.read().current.effort !== targetEffort) {
      await apply('effort', targetEffort)
    }
  }
  // A saved model with no level of its own resumes at the level it last ran, or the one a switch
  // from that model carries, as a plain resume does. The switched model's live row decides.
  const ran =
    recorded && !targetEffort
      ? (launch.spec.dialect.listedSelection?.({ model: recorded }, listed) ??
        (grouped ? options.groupedResumeSelection(recorded) : null))
      : null
  const switched = options.read().models.find((model) => model.id === targetModel)
  const level =
    ran?.model === targetModel
      ? ran.effort
      : recorded && ran && switched
        ? launch.spec.dialect.switchedEffort?.(recorded, switched)
        : undefined
  if (level && options.offersEffort(level) && options.read().current.effort !== level) {
    await write('effort', level).catch((error: unknown) => {
      if (isHandshakePassthroughError(error, connection, signal)) {
        throw error
      }
    })
  }
  if (options.read().current.model !== targetModel) {
    throw unavailable()
  }
  if (
    grouped &&
    !matchesGroupedResume(grouped, options.read().current, options.concreteModelId(), targetEffort)
  ) {
    throw unavailable()
  }
  return options.concreteModelId() ?? targetModel
}

/** The listed model (and level) a configured model name or id runs as, if the session offers it. */
export function acpConfiguredSelection(
  dialect: AcpDialect,
  configured: string | undefined,
  available: readonly ModelInfo[] | undefined,
  listed: readonly AgentSessionModelOption[],
  effort?: string
): Readonly<{ model?: string; effort?: string }> | undefined {
  // Agents that list models only through config options (DSH) name a listed id directly.
  const modelId =
    configured && available?.length
      ? available.find((model) => model.modelId === configured || model.name === configured)
          ?.modelId
      : configured
  if (!modelId) {
    return undefined
  }
  const entry = listed.find((model) => model.id === modelId)
  if (entry) {
    if (
      effort !== undefined &&
      entry.effortsKnown !== false &&
      entry.efforts.length > 0 &&
      !entry.efforts.some((choice) => choice.value === effort)
    ) {
      return undefined
    }
    return { model: modelId }
  }
  return (
    dialect.listedSelection?.({ model: modelId, ...(effort ? { effort } : {}) }, listed) ??
    undefined
  )
}

/** A new chat with no model of its own starts on the model the agent's own settings name, which its
 *  ACP server leaves unapplied; a chat naming that same model without an effort pick inherits its
 *  configured effort too. Written as the session's default, never as the chat's pick, so the
 *  catalog learns it as the configured default; returns the concrete model it now runs, if moved. */
export async function applyAcpConfiguredModel(
  { launch, connection, options, acquire, deps, signal }: AcpNewSessionModelInput,
  available: readonly ModelInfo[] | undefined,
  bound: AcpOptionWriteBound
): Promise<string | undefined> {
  const { spec } = launch
  const { model: pickedModel, effort: pickedEffort } =
    acquire?.options ?? launch.intendedOptions ?? {}
  if (
    !spec.configuredModel ||
    launch.allowUserOverrides === false ||
    launch.toolFree ||
    options.picked.has('model') ||
    (pickedModel && (pickedEffort || !spec.configuredModelNamesEffort))
  ) {
    return undefined
  }
  const configured = await spec.configuredModel(launch.env, launch.antigravityChatAuth)
  const listed = options.read().models
  const select = (effort?: string) =>
    acpConfiguredSelection(spec.dialect, configured, available, listed, effort)
  const target = select()
  // A chat's own model pick only takes the configured effort; its own effort pick, applied after,
  // must stay one the configured model offers.
  if (
    !target?.model ||
    (pickedModel
      ? pickedModel !== target.model || !target.effort
      : pickedEffort && !select(pickedEffort)?.model)
  ) {
    return undefined
  }
  const write = async (key: 'model' | 'effort', value: string): Promise<void> => {
    const resolved = options.write(key, value)
    if (resolved) {
      await writeAcpSessionOption(connection, options, resolved, { ...bound, key, value })
    }
  }
  const before = options.concreteModelId()
  try {
    if (options.read().current.model !== target.model) {
      await write('model', target.model)
    }
    const { current } = options.read()
    if (
      target.effort &&
      current.model === target.model &&
      current.effort !== target.effort &&
      options.offersEffort(target.effort)
    ) {
      await write('effort', target.effort)
    }
  } catch (error) {
    if (isHandshakePassthroughError(error, connection, signal)) {
      throw error
    }
    deps.logger?.warn('ACP configured model was not applied', {
      scope: 'acp-configured-model',
      agent: spec.agent,
      error
    })
  }
  const after = options.concreteModelId()
  return after !== before ? after : undefined
}
