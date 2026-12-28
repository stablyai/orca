import { retryAcpRequest } from '../protocol/acp-request-retry'
import { observeAcpForkSupport } from '../capabilities/acp-fork-support'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AgentSessionOptionChoice } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  applyConfigModelEfforts,
  type acpSessionPublishHooks,
  type AcpSessionModelDiscovery
} from './acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import {
  acpSessionAuthOptions,
  type AcpSessionStarted,
  type AcpSessionStartOptions
} from '../protocol/acp-session-setup'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { acpConfiguredSelection } from '../options/acp-new-session-model'
import {
  acpEffortOption,
  acpSelectByCategory,
  acpSelectChoices
} from '../options/acp-select-choices'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpSessionRuntime } from '../protocol/acp-session-runtime'
import {
  AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS,
  type AgentModelCatalogReady
} from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { fillUnknownModelEfforts } from '#shared/agent-session/options/model-catalog/agent-session-model-efforts'
import { AcpAgentError, AcpRequestTimeoutError } from '../transport/acp-errors'
import { rethrowClassifiedAcpAuthError } from '../launch/acp-auth-error-classifier'

/** Session-free capability boundary: no session methods are exposed. */
export type AcpModelCatalogConnection = {
  initialize(): Promise<InitializeResponse>
  requestSessionFreeExtension(method: string, params: unknown): Promise<unknown>
  close(): Promise<unknown>
}

export type AcpModelCatalogSessionConnection = Omit<
  AcpModelCatalogConnection,
  'requestSessionFreeExtension'
> & {
  readonly pid?: number
  start(options: AcpSessionStartOptions): Promise<AcpSessionStarted>
  setConfigOption: AcpSessionRuntime['setConfigOption']
  deleteSession(sessionId: string): Promise<unknown>
}

// OpenCode can answer -32603 while its providers are still opening; a later attempt lists them.
async function startListingSession(
  connection: AcpModelCatalogSessionConnection,
  workspace: string,
  operation?: StructuredAgentResolutionOperation,
  auth?: Pick<
    AcpSessionStartOptions,
    'authMethodId' | 'authenticateBeforeSession' | 'authMethodUnavailableMessage'
  >
): Promise<AcpSessionStarted> {
  return retryAcpRequest(
    () => connection.start({ cwd: workspace, mcpServers: [], ...auth }),
    {
      signal: operation?.signal,
      assertCurrent: () => assertStructuredAgentResolutionCurrent(operation)
    },
    (error) => error instanceof AcpAgentError && error.code === -32603
  )
}

export type AcpReadSessionModelsResult = {
  models: AgentSessionModelOption[]
  attemptedModels: string[]
  offlineFallback?: true
  /** What the agent's new chats start on, from its settings or a listing that names its configured model; `{}` when unknown. */
  configured?: { model?: string; effort?: string }
}

/** Lists models from a disposable session, learning menus for the models it starts on or switches to. */
export async function readSessionModels(
  spec: AcpLaunchSpec,
  listing: AcpSessionModelDiscovery,
  connection: AcpModelCatalogSessionConnection,
  workspace: string,
  operation?: StructuredAgentResolutionOperation,
  selectedModels?: readonly string[],
  launchedModel?: string,
  ready?: AgentModelCatalogReady<{ models: AgentSessionModelOption[]; attemptedModels: string[] }>,
  publish?: (result: { models: AgentSessionModelOption[]; attemptedModels: string[] }) => void,
  deferred?: ReturnType<typeof acpSessionPublishHooks>['deferred'],
  onSessionStarted?: (sessionId: string) => void,
  authContext?: {
    env: Readonly<Record<string, string>>
    antigravityChatAuth?: AntigravityChatAuthConfig
    launchArgs?: readonly string[]
    launchCwd?: string
    launchedAtMs?: number
  },
  configEfforts?: ReadonlyMap<string, readonly AgentSessionOptionChoice[]>,
  confirmListing?: (sessionFolder: string) => Promise<boolean>
): Promise<AcpReadSessionModelsResult> {
  const initialized = await connection.initialize()
  assertStructuredAgentResolutionCurrent(operation)
  observeAcpForkSupport(spec.agent, initialized)
  const deletes = Boolean(initialized.agentCapabilities?.sessionCapabilities?.delete)
  const { persistsOnPrompt, argsInSessionFolder, discardSession } = listing
  if (!deletes && !persistsOnPrompt && !argsInSessionFolder && !discardSession) {
    throw new Error(`${spec.agent} cannot delete a session, so it lists its models only in chats`)
  }
  const auth = authContext
    ? acpSessionAuthOptions(spec, initialized, authContext.env, authContext.antigravityChatAuth)
    : undefined
  const started = await startListingSession(connection, workspace, operation, auth).catch(
    (error: unknown) =>
      authContext?.launchArgs && authContext.launchCwd
        ? rethrowClassifiedAcpAuthError(spec.classifyAuthError, error, {
            args: authContext.launchArgs,
            cwd: authContext.launchCwd,
            env: authContext.env,
            pid: connection.pid,
            launchedAtMs: authContext.launchedAtMs,
            antigravityChatAuth: authContext.antigravityChatAuth
          })
        : Promise.reject(error)
  )
  onSessionStarted?.(started.sessionId)
  let stopped = false
  const cleanup = async (): Promise<void> => {
    stopped = true
    if (deletes) {
      await connection.deleteSession(started.sessionId).catch((error: unknown) => {
        console.warn(`[acp-model-catalog] ${spec.agent} kept its listing session:`, error)
      })
    }
  }
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession(started.response, 'new')
  // Read before probing moves the session: a chat its settings do not move starts here.
  const openedOn =
    (spec.configuredModel || listing.listingNamesConfiguredModel) && launchedModel === undefined
      ? options.configuredDefault()
      : undefined
  let models = applyConfigModelEfforts(options.read().models, configEfforts, 'unknown-only')
  const attemptedModels: string[] = []
  let fallback: { offlineFallback: true } | undefined
  let cleanupRegistered = false
  const snapshot = () => ({
    models: [...models],
    attemptedModels: [...attemptedModels],
    ...fallback
  })
  const partial = () => {
    stopped = true
    return snapshot()
  }
  const progress = () => publish?.(snapshot())
  const registerListing = (confirmed: boolean) => {
    if (!confirmed) {
      fallback = { offlineFallback: true }
      const prior = deferred?.priorOnFallback?.()
      if (prior) {
        models = fillUnknownModelEfforts(models, prior)
      }
      // Give a cold picker its choices before probing individual effort menus.
      progress()
    }
    if (ready) {
      ready(cleanup, models.length > 0 ? partial : undefined)
      cleanupRegistered = true
    }
  }
  try {
    registerListing(confirmListing ? await confirmListing(workspace) : true)
    if (launchedModel !== undefined) {
      attemptedModels.push(launchedModel)
      const running = options.read().current.model
      // An unresolved --model leaves OMP on its default with a menu that is not that model's.
      if (running !== launchedModel) {
        models = models.map((row) =>
          row.id === running ? { ...row, efforts: [], effortsKnown: false as const } : row
        )
      }
      progress()
    } else if (spec.dialect.effortChangesModel || spec.dialect.probesModelEfforts) {
      const indices = new Map(models.map((model, index) => [model.id, index]))
      const directEffortProbe =
        !spec.dialect.effortChangesModel && Boolean(spec.dialect.probesModelEfforts)
      const eagerEffortProbe = directEffortProbe && spec.dialect.probesModelEfforts === 'eager'
      const switchTimeoutMs =
        spec.dialect.probesModelEfforts === 'on-demand'
          ? AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS
          : null
      const switchModel = (configId: string, value: string) =>
        connection.setConfigOption(configId, value, undefined, undefined, switchTimeoutMs)
      // effortChangesModel and on-demand agents probe only demanded models, never the whole catalog.
      const remaining = new Set(
        selectedModels ?? (eagerEffortProbe ? models.map((model) => model.id) : [])
      )
      const visited = new Set<string>()
      const initialDemanded = new Set(selectedModels)
      const known = (id: string) => {
        const index = indices.get(id)
        return index !== undefined && models[index].effortsKnown !== false
      }
      if (!fallback && [...remaining].some((id) => indices.has(id) && !known(id))) {
        progress()
      }
      let hasUnpublishedUpdates = false
      while (!stopped) {
        const demanded = deferred?.demanded() ?? initialDemanded
        if (deferred) {
          for (const id of demanded) {
            if (!visited.has(id) && (indices.has(id) || fallback)) {
              remaining.add(id)
            }
          }
        }
        let id: string | undefined
        for (const candidate of demanded) {
          if (remaining.has(candidate)) {
            id = candidate
            break
          }
        }
        id ??= remaining.values().next().value
        if (id === undefined) {
          break
        }
        remaining.delete(id)
        visited.add(id)
        const index = indices.get(id)
        if (index === undefined) {
          // A verified choice can be absent during startup. Reopening it must not relaunch DSH.
          if (fallback) {
            attemptedModels.push(id)
          }
          continue
        }
        if (known(id)) {
          continue
        }
        assertStructuredAgentResolutionCurrent(operation)
        let conclusive = false
        try {
          const directModelConfigId = directEffortProbe
            ? acpSelectByCategory(options.configOptions, 'model')?.id
            : undefined
          if (directModelConfigId) {
            const reply = await switchModel(directModelConfigId, id)
            if (!stopped) {
              assertStructuredAgentResolutionCurrent(operation)
              options.adoptConfigOptions(reply.configOptions)
              const modelOpt = acpSelectByCategory(reply.configOptions, 'model')
              if (modelOpt?.currentValue === id) {
                const effortOpt = acpEffortOption(reply.configOptions)
                const efforts = effortOpt
                  ? acpSelectChoices(effortOpt).map((choice) => ({
                      value: spec.dialect.wireEffortValue
                        ? spec.dialect.wireEffortValue.toOrca(choice.value)
                        : choice.value,
                      label: choice.name,
                      ...(choice.description ? { description: choice.description } : {})
                    }))
                  : []
                const { effortsKnown: _known, ...baseRow } = models[index]
                models[index] = { ...baseRow, efforts }
                conclusive = true
              }
            }
          } else {
            for (let attempt = 0; attempt < 2 && !stopped; attempt++) {
              const write = options.write('model', id)
              if (write?.method !== 'config') {
                conclusive = true
                break
              }
              const reply = await switchModel(write.configId, write.value)
              if (stopped) {
                break
              }
              assertStructuredAgentResolutionCurrent(operation)
              options.adoptConfigOptions(reply.configOptions)
              const observed = options.read()
              if (observed.current.model !== id) {
                continue
              }
              const learned = observed.models.find((row) => row.id === id)
              if (learned) {
                models[index] = learned
              }
              conclusive = true
              break
            }
          }
        } catch (error) {
          assertStructuredAgentResolutionCurrent(operation)
          // A late switch can still change this session. Retire it and leave the model retryable.
          if (error instanceof AcpRequestTimeoutError) {
            break
          }
          conclusive = true
        }
        if (conclusive) {
          // Retry a provisional menu on a healthy listing, but keep refusals bounded.
          if (!fallback || !known(id)) {
            attemptedModels.push(id)
          }
          if (deferred?.demanded().has(id)) {
            progress()
          } else if (deferred) {
            deferred.defer(snapshot, known)
          } else {
            // Without deferred flushing, publish once after probing to avoid O(N^2) copies.
            hasUnpublishedUpdates = true
          }
        }
      }
      if (hasUnpublishedUpdates && !stopped) {
        progress()
      }
      stopped = true
    }
    // A session launched on a picked model hides where chats start; keep the recorded default.
    const sessionShowsDefault = listing.listingNamesConfiguredModel && launchedModel === undefined
    if ((!authContext || !spec.configuredModel) && !sessionShowsDefault) {
      return { models, attemptedModels, ...fallback }
    }
    // Chats start on the settings model when the session lists it, else where the session opened
    // (the built-in default, or the configured model for listings that name it), so a removed
    // model cannot stay the default.
    const settings =
      authContext && spec.configuredModel
        ? acpConfiguredSelection(
            spec.dialect,
            await spec.configuredModel(authContext.env, authContext.antigravityChatAuth),
            started.response.models?.availableModels,
            models
          )
        : undefined
    const model = settings?.model ?? openedOn?.modelId
    const effort = settings?.model ? settings.effort : openedOn?.effort
    return {
      models,
      attemptedModels,
      ...fallback,
      configured: model ? { model, ...(effort ? { effort } : {}) } : {}
    }
  } finally {
    if (!cleanupRegistered) {
      await cleanup()
    }
  }
}
