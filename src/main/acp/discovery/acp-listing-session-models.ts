import { retryAcpRequest } from '../protocol/acp-request-retry'
import { observeAcpForkSupport } from '../capabilities/acp-fork-support'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AgentSessionOptionChoice } from '#shared/agent-session/agent-session-wire'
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
import type { AntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { acpConfiguredSelection } from '../options/acp-new-session-model'
import type {
  InitializeResponse,
  SetSessionConfigOptionResponse
} from '../generated/acp-protocol.generated'
import type { AgentModelCatalogReady } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import {
  AcpSessionModelList,
  probeAcpModelEfforts,
  type AcpSessionModelProgress
} from './acp-model-effort-probe'
import { AcpAgentError } from '../transport/acp-errors'
import { rethrowClassifiedAcpAuthError } from '../launch/acp-auth-error-classifier'
import type { AcpAgentConnection } from '../process/acp-agent-connection'
import { watchOpenCodeListing } from './opencode-listing-updates'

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
  subscribe?: AcpAgentConnection['subscribe']
  start(
    options: AcpSessionStartOptions,
    received?: (session: AcpSessionStarted) => void
  ): Promise<AcpSessionStarted>
  setConfigOption(configId: string, value: string): Promise<SetSessionConfigOptionResponse>
  deleteSession(sessionId: string): Promise<unknown>
  requestExtension?(method: string, params: unknown): Promise<unknown>
}

export type AcpReadSessionModelsResult = AcpSessionModelProgress & {
  /** What the agent's new chats start on, from its settings or a listing that names its configured model; `{}` when unknown. */
  configured?: { model?: string; effort?: string }
}

type AcpListingAuthContext = {
  env: Readonly<Record<string, string>>
  antigravityChatAuth?: AntigravityChatAuthConfig
  launchArgs?: readonly string[]
  launchCwd?: string
  launchedAtMs?: number
}

type AcpSessionModelsRequest = {
  spec: AcpLaunchSpec
  listing: AcpSessionModelDiscovery
  connection: AcpModelCatalogSessionConnection
  workspace: string
  operation?: StructuredAgentResolutionOperation
  selectedModels?: readonly string[]
  /** The model the agent was launched on; its menu is the only one the session shows. */
  launchedModel?: string
  ready?: AgentModelCatalogReady<AcpSessionModelProgress>
  publish?: (result: AcpReadSessionModelsResult) => void
  deferred?: ReturnType<typeof acpSessionPublishHooks>['deferred']
  onSessionStarted?: (sessionId: string) => void
  authContext?: AcpListingAuthContext
  configEfforts?: ReadonlyMap<string, readonly AgentSessionOptionChoice[]>
  confirmListing?: (sessionFolder: string) => Promise<boolean>
}

/** Lists models from a disposable session, learning menus for the models it starts on or switches to. */
export async function readSessionModels(
  request: AcpSessionModelsRequest
): Promise<AcpReadSessionModelsResult> {
  const { spec, listing, connection, operation, launchedModel, ready, deferred } = request
  const initialized = await connection.initialize()
  assertStructuredAgentResolutionCurrent(operation)
  observeAcpForkSupport(spec.agent, initialized)
  const deletes = Boolean(initialized.agentCapabilities?.sessionCapabilities?.delete)
  const { persistsOnPrompt, argsInSessionFolder, discardSession } = listing
  if (!deletes && !persistsOnPrompt && !argsInSessionFolder && !discardSession) {
    throw new Error(`${spec.agent} cannot delete a session, so it lists its models only in chats`)
  }
  const start = performance.now()
  let updates: ReturnType<typeof watchOpenCodeListing>
  // Subscribe at receipt: an update can share the same read as the session/new reply.
  const started = await startListingSession(request, initialized, (session) => {
    updates = watchOpenCodeListing(spec.agent, connection, session, performance.now() - start)
  })
  request.onSessionStarted?.(started.sessionId)
  let stopped = false
  let cleaned = false
  const cleanup = async (): Promise<void> => {
    stopped = true
    if (cleaned) {
      return
    }
    cleaned = true
    updates?.finish()
    if (deletes) {
      await connection.deleteSession(started.sessionId).catch((error: unknown) => {
        console.warn(`[acp-model-catalog] ${spec.agent} kept its listing session:`, error)
      })
    }
  }
  let cleanupRegistered = false
  // Register cleanup before awaiting listModels so cancellation can delete the session while the
  // runner still keeps this connection open; later ready() calls add partial snapshots only.
  if (ready) {
    ready(cleanup)
    cleanupRegistered = true
  }
  try {
    const options = new AcpStructuredOptions(spec.dialect)
    options.adoptSession(started.response, 'new')
    const { listModels } = spec.dialect
    const { requestExtension } = connection
    if (listModels && requestExtension) {
      options.fullModelList = await listModels(
        (method, params) => requestExtension.call(connection, method, params),
        started.sessionId
      )
      assertStructuredAgentResolutionCurrent(operation)
    }
    // Read before probing moves the session: a chat its settings do not move starts here.
    const openedOn =
      (spec.configuredModel || listing.listingNamesConfiguredModel) && launchedModel === undefined
        ? options.configuredDefault()
        : undefined
    const readList = () =>
      new AcpSessionModelList(
        applyConfigModelEfforts(options.read().models, request.configEfforts, 'unknown-only')
      )
    let list = readList()
    const publish = () => request.publish?.(list.snapshot())
    if (request.confirmListing && !(await request.confirmListing(request.workspace))) {
      list.useAsFallback(deferred?.priorOnFallback?.())
      // Give a cold picker its choices before probing individual effort menus.
      publish()
    }
    if (ready) {
      const partial = () => {
        stopped = true
        return list.snapshot()
      }
      ready(cleanup, list.models.length > 0 ? partial : undefined)
      cleanupRegistered = true
    }
    if (updates) {
      const menu = await updates.menu
      if (stopped) {
        return list.snapshot()
      }
      if (menu) {
        options.adoptConfigOptions(menu)
        list = readList()
      }
    }
    if (launchedModel !== undefined) {
      list.attemptedModels.push(launchedModel)
      const running = options.read().current.model
      // An unresolved --model leaves OMP on its default with a menu that is not that model's.
      if (running !== launchedModel) {
        list.forgetEfforts(running)
      }
      publish()
    } else if (spec.dialect.effortChangesModel || spec.dialect.probesModelEfforts) {
      await probeAcpModelEfforts({
        connection,
        options,
        list,
        operation,
        isStopped: () => stopped,
        selectedModels: request.selectedModels,
        deferred,
        publish
      })
    }
    const configured = await readConfiguredDefault(request, started, list, openedOn)
    const result = { ...list.snapshot(), ...(configured ? { configured } : {}) }
    // The provider's full list is usable before its disposable session has been deleted.
    if (listModels && requestExtension) {
      assertStructuredAgentResolutionCurrent(operation)
      request.publish?.(result)
    }
    return result
  } finally {
    if (!cleanupRegistered) {
      await cleanup()
    }
  }
}

async function startListingSession(
  { spec, connection, workspace, operation, authContext }: AcpSessionModelsRequest,
  initialized: InitializeResponse,
  received: (session: AcpSessionStarted) => void
): Promise<AcpSessionStarted> {
  const auth =
    authContext &&
    acpSessionAuthOptions(spec, initialized, authContext.env, authContext.antigravityChatAuth)
  try {
    // OpenCode can answer -32603 while its providers are still opening; a later attempt lists them.
    return await retryAcpRequest(
      () => connection.start({ cwd: workspace, mcpServers: [], ...auth }, received),
      {
        signal: operation?.signal,
        assertCurrent: () => assertStructuredAgentResolutionCurrent(operation)
      },
      (error) => error instanceof AcpAgentError && error.code === -32603
    )
  } catch (error) {
    if (!authContext?.launchArgs || !authContext.launchCwd) {
      throw error
    }
    return rethrowClassifiedAcpAuthError(spec.classifyAuthError, error, {
      args: authContext.launchArgs,
      cwd: authContext.launchCwd,
      env: authContext.env,
      pid: connection.pid,
      launchedAtMs: authContext.launchedAtMs,
      antigravityChatAuth: authContext.antigravityChatAuth
    })
  }
}

/**
 * Chats start on the settings model when the session lists it, else where the session opened (the
 * built-in default, or the configured model for listings that name it), so a removed model cannot
 * stay the default. Undefined keeps the recorded default.
 */
async function readConfiguredDefault(
  { spec, listing, launchedModel, authContext }: AcpSessionModelsRequest,
  started: AcpSessionStarted,
  list: AcpSessionModelList,
  openedOn: ReturnType<AcpStructuredOptions['configuredDefault']> | undefined
): Promise<AcpReadSessionModelsResult['configured']> {
  // A session launched on a picked model hides where chats start.
  const sessionShowsDefault = listing.listingNamesConfiguredModel && launchedModel === undefined
  if (!(authContext && spec.configuredModel) && !sessionShowsDefault) {
    return undefined
  }
  const settings =
    authContext && spec.configuredModel
      ? acpConfiguredSelection(
          spec.dialect,
          await spec.configuredModel(authContext.env, authContext.antigravityChatAuth),
          started.response.models?.availableModels,
          list.models
        )
      : undefined
  const model = settings?.model ?? openedOn?.modelId
  const effort = settings?.model ? settings.effort : openedOn?.effort
  return model ? { model, ...(effort ? { effort } : {}) } : {}
}
