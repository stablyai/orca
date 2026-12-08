import type { AgentSessionOptionsResult } from '../../../shared/agent-session/options/protocol/agent-session-options-result'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { ModelInfo } from '../generated/acp-protocol.generated'
import type { AcpConversationBackend } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpSessionStarted } from '../protocol/acp-session-setup'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { AcpAuthRequiredError, isAcpAuthenticateFailure } from '../transport/acp-errors'
import { writeAcpSessionOption, type AcpOptionWriteBound } from './acp-session-option-write'
import type { AcpStructuredOptions } from './acp-structured-options'

export function resolveConfiguredModelSelection(input: {
  configuredModel: string
  availableModels: readonly Pick<ModelInfo, 'modelId' | 'name'>[]
  listed: AgentSessionOptionsResult['models']
  listedSelection?: AcpDialect['listedSelection']
  hasSavedEffort: boolean
}): { model: string; effort?: string } | null {
  const { configuredModel, availableModels, listed, listedSelection, hasSavedEffort } = input
  const matched =
    availableModels.find((model) => model.name === configuredModel) ??
    availableModels.find((model) => model.modelId === configuredModel)
  if (!matched) {
    return null
  }
  const split = listedSelection?.({ model: matched.modelId }, listed)
  const targetModel = split?.model ?? matched.modelId
  const entry = listed.find((model) => model.id === targetModel)
  if (!entry) {
    return null
  }
  const targetEffort =
    !hasSavedEffort &&
    split?.effort !== undefined &&
    entry.efforts.some((effort) => effort.value === split.effort)
      ? split.effort
      : undefined
  return { model: targetModel, ...(targetEffort !== undefined ? { effort: targetEffort } : {}) }
}

function isHandshakePassthroughError(
  error: unknown,
  connection: Pick<AcpStructuredConnection, 'exited' | 'closed'>,
  signal?: AbortSignal
): boolean {
  return (
    Boolean(signal?.aborted) ||
    connection.exited ||
    connection.closed ||
    error instanceof AcpAuthRequiredError ||
    isAcpAuthenticateFailure(error)
  )
}

export async function applyAcpConfiguredModel(
  input: {
    launch: AcpStructuredLaunch
    connection: AcpStructuredConnection
    options: AcpStructuredOptions
    deps: Pick<AcpStructuredSessionAdapterDeps, 'logger'>
  },
  started: AcpSessionStarted,
  bound: AcpOptionWriteBound
): Promise<string | undefined> {
  const { launch, connection, options, deps } = input
  if (launch.launchModel || launch.intendedOptions?.model || !launch.configuredModel) {
    return undefined
  }
  const target = resolveConfiguredModelSelection({
    configuredModel: launch.configuredModel,
    availableModels: started.response.models?.availableModels ?? [],
    listed: options.read().models,
    listedSelection: launch.spec.dialect.listedSelection,
    hasSavedEffort: Boolean(launch.intendedOptions?.effort)
  })
  if (!target) {
    return undefined
  }
  try {
    if (options.read().current.model !== target.model) {
      const modelWrite = options.write('model', target.model)
      if (!modelWrite) {
        return undefined
      }
      await writeAcpSessionOption(connection, options, modelWrite, {
        ...bound,
        key: 'model',
        value: target.model
      })
    }
    if (options.read().current.model !== target.model) {
      return undefined
    }
    if (
      target.effort !== undefined &&
      options.offersEffort(target.effort) &&
      options.read().current.effort !== target.effort
    ) {
      const effortWrite = options.write('effort', target.effort)
      if (effortWrite) {
        await writeAcpSessionOption(connection, options, effortWrite, {
          ...bound,
          key: 'effort',
          value: target.effort
        })
      }
    }
  } catch (error) {
    if (isHandshakePassthroughError(error, connection, bound.signal)) {
      throw error
    }
    deps.logger?.warn('ACP configured default model was not applied', {
      scope: 'acp-configured-model',
      agent: launch.spec.agent,
      configuredModel: launch.configuredModel,
      error
    })
  }
  return options.read().current.model === target.model ? options.concreteModelId() : undefined
}

export async function restoreReplacementModel(
  {
    launch,
    connection,
    options,
    signal
  }: {
    launch: AcpStructuredLaunch
    connection: AcpStructuredConnection
    options: AcpStructuredOptions
    signal: AbortSignal
  },
  backend: AcpConversationBackend,
  write: (key: 'model' | 'effort', value: string) => Promise<unknown>
): Promise<string | undefined> {
  const { model: pinnedModel, effort: pinnedEffort } = launch.intendedOptions ?? {}
  const raw = pinnedModel ?? backend.recordedModel?.(launch.resume?.cursor)
  const listed = raw ? options.read().models : []
  if (!raw || listed.length === 0) {
    return undefined
  }
  const intended =
    !pinnedModel && pinnedEffort && !listed.some((model) => model.id === raw)
      ? (backend.recordedModel?.(launch.resume?.cursor, pinnedEffort) ?? raw)
      : raw
  const split = launch.spec.dialect.listedSelection?.(
    { model: intended, ...(pinnedEffort ? { effort: pinnedEffort } : {}) },
    listed
  )
  const targetModel = split?.model ?? intended
  const targetEffort = split?.effort ?? pinnedEffort
  const entry = listed.find((model) => model.id === targetModel)
  const label =
    entry && targetEffort ? `${entry.label} (${targetEffort})` : (entry?.label ?? intended)
  const unavailable = (cause?: unknown) =>
    new AgentSessionStartFailure(
      cause ?? new Error(`${launch.spec.agent} could not use ${label}`),
      'never',
      agentSessionFailureFact('modelUnavailable', { detail: providerDiagnostic(label, 'log') })
    )
  if (
    !entry ||
    (targetEffort !== undefined &&
      entry.effortsKnown !== false &&
      entry.efforts.length > 0 &&
      !entry.efforts.some((effort) => effort.value === targetEffort))
  ) {
    throw unavailable()
  }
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
    if (options.refusesEffort(targetEffort)) {
      throw unavailable()
    }
    if (options.offersEffort(targetEffort) && options.read().current.effort !== targetEffort) {
      await apply('effort', targetEffort)
    }
  }
  if (options.read().current.model !== targetModel) {
    throw unavailable()
  }
  return options.concreteModelId()
}
