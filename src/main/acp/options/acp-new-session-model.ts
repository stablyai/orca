import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { ModelInfo } from '../generated/acp-protocol.generated'
import type { AcpConversationBackend } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import {
  AcpAgentError,
  AcpAuthRequiredError,
  isAcpAuthenticateFailure,
  temporaryAcpProviderAnswer
} from '../transport/acp-errors'
import { acpEffortOption } from './acp-select-choices'
import { type AcpOptionWriteBound, writeAcpSessionOption } from './acp-session-option-write'
import type { AcpStructuredOptions } from './acp-structured-options'

// The model a new session starts on, before the chat's first turn.
type AcpNewSessionModelInput = {
  launch: AcpStructuredLaunch
  connection: AcpStructuredConnection
  options: AcpStructuredOptions
  acquire?: { startedFor?: string | undefined; options?: Readonly<Record<string, string>> }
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

function isOptionRejection(error: unknown): boolean {
  return (
    error instanceof AgentSessionOptionRejectedError ||
    (error instanceof AcpAgentError && !temporaryAcpProviderAnswer(error))
  )
}

function replacementModelTarget(
  { launch, options, acquire }: AcpNewSessionModelInput,
  backend: AcpConversationBackend | undefined
) {
  const { model: pinnedModel, effort: pinnedEffort } =
    acquire?.options ?? launch.intendedOptions ?? {}
  const { dialect } = launch.spec
  if (!backend && (!dialect.chatModelSplitsVariant || !pinnedModel?.includes('#'))) {
    return undefined
  }
  const recorded = backend?.recordedModel?.(launch.resume?.cursor)
  const raw = pinnedModel ?? recorded
  if (!raw) {
    return undefined
  }
  const listed = options.read().models
  const intended =
    !pinnedModel && pinnedEffort && !listed.some((model) => model.id === raw)
      ? (backend?.recordedModel?.(launch.resume?.cursor, pinnedEffort) ?? raw)
      : raw
  const listedSelection = (model: string, effort?: string) =>
    dialect.listedSelection?.({ model, ...(effort ? { effort } : {}) }, listed) ??
    options.groupedSelection(model, effort)
  const split = listedSelection(intended, pinnedEffort)
  if (!backend && !split) {
    return undefined
  }
  const targetModel = split?.model ?? intended
  const variant =
    dialect.chatModelSplitsVariant && intended.startsWith(`${targetModel}#`)
      ? intended.slice(targetModel.length + 1)
      : undefined
  const targetEffort = variant ? (pinnedEffort ?? variant) : (split?.effort ?? pinnedEffort)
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
  const pinModel = !backend && dialect.pinInitialModel
  const listedRefusesEffort =
    targetEffort !== undefined &&
    entry.effortsKnown !== false &&
    entry.efforts.length > 0 &&
    !entry.efforts.some((effort) => effort.value === targetEffort)
  return {
    intended,
    targetModel,
    targetEffort,
    variant,
    recorded,
    listedSelection,
    unavailable,
    pinModel,
    listedRefusesEffort
  }
}

export async function restoreReplacementModel(
  input: AcpNewSessionModelInput,
  backend: AcpConversationBackend | undefined,
  write: (key: 'model' | 'effort', value: string) => Promise<unknown>
): Promise<string | undefined> {
  const target = replacementModelTarget(input, backend)
  if (!target) {
    return undefined
  }
  const { intended, targetModel, targetEffort, variant, unavailable } = target
  const { launch, connection, options, signal } = input
  const apply = async (key: 'model' | 'effort', value: string, expected = value) => {
    try {
      await write(key, value)
    } catch (error) {
      // A transport failure during a variant switch says nothing about whether the model exists.
      if (!backend && !isOptionRejection(error)) {
        throw error
      }
      throw isHandshakePassthroughError(error, connection, signal) ? error : unavailable(error)
    }
    const current = options.read().current[key]
    const qualifiedEcho =
      key === 'model' && value === intended && variant && current === `${targetModel}/${variant}`
    if (current !== expected && !qualifiedEcho) {
      throw unavailable()
    }
  }
  const qualified = !backend && variant && !acpEffortOption(options.configOptions)
  if (qualified) {
    // A model-only server validates the qualified id and can echo either spelling.
    await apply('model', intended, targetModel)
    if (!acpEffortOption(options.configOptions)) {
      return undefined
    }
  } else if (target.pinModel || options.currentModel() !== targetModel) {
    await apply('model', targetModel)
  }
  if (targetEffort !== undefined) {
    // The switched model's live menu decides; the listed efforts only stand in without one.
    const offered = options.offersEffort(targetEffort)
    // A turn can start on its own effort even if the saved variant has disappeared.
    const turnChoice = !backend && input.acquire?.startedFor && offered
    if (
      variant &&
      !turnChoice &&
      !(variant === targetEffort ? offered : options.offersEffort(variant))
    ) {
      options.invalidateInput('model')
      throw unavailable()
    }
    if (
      backend &&
      (options.refusesEffort(targetEffort) || (!offered && target.listedRefusesEffort))
    ) {
      throw unavailable()
    }
    const effort = offered ? targetEffort : !backend ? variant : undefined
    if (effort && options.read().current.effort !== effort) {
      await apply('effort', effort)
    }
  }
  // A saved model with no level of its own resumes at the level it last ran, or the one a switch
  // from that model carries, as a plain resume does. The switched model's live row decides.
  const { recorded, listedSelection } = target
  const ran = recorded && !targetEffort ? listedSelection(recorded) : null
  const switched = ran && options.read().models.find((model) => model.id === targetModel)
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
  const current = options.currentModel()
  if (current !== targetModel && !(qualified && current === `${targetModel}/${variant}`)) {
    throw unavailable()
  }
  if (variant && !backend) {
    options.adoptLaunchModel(intended)
  }
  return options.concreteModelId() ?? targetModel
}

function uniqueMatch<T>(items: readonly T[], matches: (item: T) => boolean): T | undefined {
  let matched: T | undefined
  for (const item of items) {
    if (!matches(item)) {
      continue
    }
    if (matched !== undefined) {
      return undefined
    }
    matched = item
  }
  return matched
}

function acceptsEffort(entry: AgentSessionModelOption, effort: string | undefined): boolean {
  return (
    effort === undefined ||
    entry.effortsKnown === false ||
    entry.efforts.length === 0 ||
    entry.efforts.some((choice) => choice.value === effort)
  )
}

/** The listed model (and level) a configured model name or id runs as, if the session offers it. */
export function acpConfiguredSelection(
  dialect: AcpDialect,
  configured: string | undefined,
  available: readonly ModelInfo[] | undefined,
  listed: readonly AgentSessionModelOption[],
  effort?: string
): Readonly<{ model?: string; effort?: string }> | undefined {
  if (!configured) {
    return undefined
  }
  // Legacy `availableModels` can name a per-effort variant whose collapsed family lives in `listed`.
  const availableMatch = available?.length
    ? (
        available.find((model) => model.modelId === configured) ??
        uniqueMatch(available, (model) => model.name === configured)
      )?.modelId
    : undefined
  const modelId = availableMatch ?? configured
  const byId = listed.find((model) => model.id === modelId)
  if (byId) {
    return acceptsEffort(byId, effort) ? { model: byId.id } : undefined
  }
  const dialectSelection = dialect.listedSelection?.(
    { model: modelId, ...(effort ? { effort } : {}) },
    listed
  )
  if (dialectSelection) {
    return dialectSelection
  }
  // ACP `configOptions` listings may pair a model id with the display label saved in settings.
  const byLabel = uniqueMatch(listed, (model) => model.label === configured)
  return byLabel && acceptsEffort(byLabel, effort) ? { model: byLabel.id } : undefined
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
