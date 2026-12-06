import { retryAcpRequest } from '../protocol/acp-request-retry'
import { observeAcpForkSupport } from '../capabilities/acp-fork-support'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AcpSessionModelDiscovery } from './acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import {
  acpSessionAuthOptions,
  type AcpSessionStarted,
  type AcpSessionStartOptions
} from '../protocol/acp-session-setup'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { acpEffortOption, acpSelectChoices } from '../options/acp-select-choices'
import type {
  InitializeResponse,
  SetSessionConfigOptionResponse
} from '../generated/acp-protocol.generated'
import type {
  AgentModelCatalogReady,
  runAgentModelCatalogListing
} from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import type { AgentModelCatalogProgress } from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import { AcpAgentError } from '../transport/acp-errors'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type { ProviderAcquisitionConnection } from '../../provider-process/provider-acquisition-starts'
import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import type { AcpLaunchInvocationDeps } from '../launch/acp-structured-launch-resolution'
import type { AgentCliVersionReader } from '../../agent-launch/preflight/agent-cli-version-probe'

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
  start(options: AcpSessionStartOptions): Promise<AcpSessionStarted>
  setConfigOption(configId: string, value: string): Promise<SetSessionConfigOptionResponse>
  deleteSession(sessionId: string): Promise<unknown>
}

export type AcpListingConnect<C> = (
  launch: ProviderProcessLaunch,
  options: AcpAgentConnectionOptions
) => C & ProviderAcquisitionConnection

/** Injected seams of the model catalog probe: connection factories, version reads and listings. */
export type AcpModelCatalogProbeDeps = AcpLaunchInvocationDeps & {
  resolveSavedEnvironment?: () => Promise<Record<string, string>>
  probeVersion?: AgentCliVersionReader
  connect?: AcpListingConnect<AcpModelCatalogConnection>
  connectSession?: AcpListingConnect<AcpModelCatalogSessionConnection>
  runListing?: typeof runAgentModelCatalogListing
  discardExitWaitMs?: number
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
  deferred?: {
    defer: (
      read: () => { models: AgentSessionModelOption[]; attemptedModels: string[] },
      known: (model: string) => boolean
    ) => void
    demanded: NonNullable<AgentModelCatalogProgress['demanded']>
  },
  onSessionStarted?: (sessionId: string) => void,
  authContext?: {
    env: Readonly<Record<string, string>>
    antigravityChatAuth?: AntigravityChatAuthConfig
  }
): Promise<{ models: AgentSessionModelOption[]; attemptedModels: string[] }> {
  const initialized = await connection.initialize()
  assertStructuredAgentResolutionCurrent(operation)
  observeAcpForkSupport(spec.agent, initialized)
  const deletes = Boolean(initialized.agentCapabilities?.sessionCapabilities?.delete)
  if (!deletes && !listing.argsInSessionFolder && !listing.discardSession) {
    throw new Error(`${spec.agent} cannot delete a session, so it lists its models only in chats`)
  }
  const auth = authContext
    ? acpSessionAuthOptions(spec, initialized, authContext.env, authContext.antigravityChatAuth)
    : undefined
  const started = await startListingSession(connection, workspace, operation, auth)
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
  let models = [...options.read().models]
  const attemptedModels: string[] = []
  const partial = () => {
    stopped = true
    return { models: [...models], attemptedModels: [...attemptedModels] }
  }
  ready?.(cleanup, models.length > 0 ? partial : undefined)
  const progress = () => publish?.({ models: [...models], attemptedModels: [...attemptedModels] })
  try {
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
      progress()
      const indices = new Map(models.map((model, index) => [model.id, index]))
      const remaining = new Set(selectedModels ?? models.map((model) => model.id))
      const visited = new Set<string>()
      const known = (id: string) => {
        const index = indices.get(id)
        return index !== undefined && models[index].effortsKnown !== false
      }
      const snapshot = () => ({ models: [...models], attemptedModels: [...attemptedModels] })
      while (!stopped) {
        const demanded = deferred?.demanded() ?? new Set(selectedModels)
        for (const id of demanded) {
          if (!visited.has(id) && indices.has(id)) {
            remaining.add(id)
          }
        }
        const id = [...demanded].find((id) => remaining.has(id)) ?? remaining.values().next().value
        if (id === undefined) {
          break
        }
        remaining.delete(id)
        visited.add(id)
        const index = indices.get(id)
        if (index === undefined || known(id)) {
          continue
        }
        assertStructuredAgentResolutionCurrent(operation)
        let conclusive = false
        try {
          const directModelConfigId =
            !spec.dialect.effortChangesModel && spec.dialect.probesModelEfforts
              ? options.configOptions.find(
                  (opt) => opt.type === 'select' && opt.category === 'model'
                )?.id
              : undefined
          for (let attempt = 0; attempt < 2 && !stopped; attempt++) {
            const configId =
              directModelConfigId ??
              (() => {
                const write = options.write('model', id)
                return write?.method === 'config' ? write.configId : undefined
              })()
            const wireValue = directModelConfigId
              ? id
              : (() => {
                  const write = options.write('model', id)
                  return write?.method === 'config' ? write.value : undefined
                })()
            if (!configId || wireValue === undefined) {
              conclusive = true
              break
            }
            const reply = await connection.setConfigOption(configId, wireValue)
            if (stopped) {
              break
            }
            assertStructuredAgentResolutionCurrent(operation)
            options.adoptConfigOptions(reply.configOptions)
            if (directModelConfigId) {
              const modelOpt = reply.configOptions.find(
                (opt) => opt.type === 'select' && opt.category === 'model'
              )
              if (modelOpt?.type !== 'select' || modelOpt.currentValue !== id) {
                continue
              }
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
              break
            }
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
        } catch {
          assertStructuredAgentResolutionCurrent(operation)
          conclusive = true
        }
        if (conclusive) {
          attemptedModels.push(id)
        }
        if (deferred?.demanded().has(id)) {
          progress()
        } else if (deferred) {
          deferred.defer(snapshot, known)
        } else {
          progress()
        }
      }
      stopped = true
    }
    return { models, attemptedModels }
  } finally {
    if (!ready) {
      await cleanup()
    }
  }
}
