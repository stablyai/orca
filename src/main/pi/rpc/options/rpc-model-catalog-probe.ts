import { agentModelCatalogInputStamp } from '../../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation,
  type StructuredAgentCommandSettings
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { requireLegacyAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { resolveCliCommand } from '#shared/shell/command-resolution/node-cli-command-resolution'
import {
  readAgentCliVersion,
  type AgentCliVersionReader
} from '../../../agent-launch/preflight/agent-cli-version-probe'
import { JsonlRpcAgentConnection } from '../../../jsonl-rpc/agent-connection'
import type {
  AgentModelCatalogProgress,
  AgentModelCatalogProbe,
  AgentModelCatalogLookup
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from '../../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { runAgentModelCatalogSession } from '../../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { modelCatalogWorkerSpawner } from '../../../native-chat/agent-model-catalog/agent-model-catalog-worker-spawn'
import { AgentModelCatalogUnavailableError } from '../../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'
import type { ProviderProcessLaunch } from '../../../provider-process/provider-process-launch'
import type { ProviderProcessSpawner } from '../../../provider-process/provider-process-spawn'
import {
  buildPiRpcLaunch,
  piRpcSessionlessEnvironment,
  piSessionlessToolLimit
} from '../launch/rpc-launch'
import { checkPiRpcVersion, resolvePiRpcInvocation } from '../launch/rpc-launch-resolution'
import { piModelOptionId, readPiRpcModelOptions, type PiRpcRequester } from './rpc-model-options'
import { piRpcModelSchema } from './rpc-model-schema'
import { piStoredCredentialProviders } from '../../pi-stored-credential-providers'
import { endpointProfileLaunchEnv } from '../../../endpoint-profiles/endpoint-profile-launch-env'
import { piEndpointProfileLaunch } from '../launch/pi-endpoint-profile'

export type PiSessionlessProbeConnection = PiRpcRequester & {
  close(): Promise<unknown>
  readonly pid?: number | undefined
  readonly spawned?: Promise<void>
}

const discoveryStateSchema = lazyZodSchema(() =>
  z.object({
    model: piRpcModelSchema.pick({ provider: true, id: true }).nullish(),
    thinkingLevel: z.unknown().optional()
  })
)

export type PiModelCatalogProbeDeps = {
  resolveSavedEnvironment?: () => Promise<NodeJS.ProcessEnv>
  resolveEnvironment: () => Promise<NodeJS.ProcessEnv>
  /** Refresh once on a missing Pi binary; absent disables retry. */
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  resolveCommand?: typeof resolveCliCommand
  probeVersion?: AgentCliVersionReader
  connect?: (launch: ProviderProcessLaunch) => PiSessionlessProbeConnection
  homePath?: string
  /** Where the endpoint profile's extension is written; absent lists without a profile. */
  dataDirectory?: string
}

export function connectPiSessionlessProbe(
  launch: ProviderProcessLaunch,
  spawnImpl?: ProviderProcessSpawner
): PiSessionlessProbeConnection {
  const options = {
    // Cancel dialogs after binding; Pi cannot read replies to session_start dialogs before binding.
    onRecord: (frame: Record<string, unknown>) => {
      if (
        frame.type === 'extension_ui_request' &&
        (typeof frame.id === 'string' || typeof frame.id === 'number')
      ) {
        void conn
          .send({ type: 'extension_ui_response', id: frame.id, cancelled: true })
          .catch(() => undefined)
      }
    }
  }
  const conn: JsonlRpcAgentConnection = new JsonlRpcAgentConnection(launch, options, spawnImpl)
  return conn
}

export function createPiModelCatalogProbe(deps: PiModelCatalogProbeDeps): AgentModelCatalogProbe {
  const resolve = async (
    accountHome: Parameters<AgentModelCatalogProbe>[0],
    _workspace: string,
    lookup: AgentModelCatalogLookup = 'recover',
    operation?: StructuredAgentResolutionOperation
  ) => {
    assertStructuredAgentResolutionCurrent(operation)
    const cwd = deps.homePath ?? homedir()
    const accountDir = requireLegacyAgentSessionAccountHome(accountHome).path
    const { env, command, prefixArgs } = await resolvePiRpcInvocation({
      operation,
      accountDir,
      resolveEnvironment:
        lookup === 'recover'
          ? deps.resolveEnvironment
          : (deps.resolveSavedEnvironment ?? deps.resolveEnvironment),
      commandSettings: deps.resolveCommandSettings?.(),
      resolveCommand: deps.resolveCommand,
      refreshEnvironmentAfterMiss:
        lookup === 'recover' ? deps.refreshEnvironmentAfterMiss : undefined,
      resolveWorkingDirectory: () => cwd
    })
    assertStructuredAgentResolutionCurrent(operation)
    // The listing runs on the endpoint profile new chats use; its models are keyed by the catalog wrapper.
    const endpoint = deps.dataDirectory
      ? await endpointProfileLaunchEnv('pi', deps.resolveCommandSettings?.())
      : { env: {} }
    assertStructuredAgentResolutionCurrent(operation)
    return {
      identity: { command, prefixArgs, cwd },
      inputStamp: JSON.stringify(
        await Promise.all([
          agentModelCatalogInputStamp({
            command,
            prefixArgs,
            cwd,
            env,
            configFiles: [join(accountDir, 'models.json'), join(accountDir, 'settings.json')],
            inspectInstallPackage: true
          }),
          // Pi rewrites auth.json on every token refresh, so only its providers count; missing equals
          // Pi's first-run `{}`, so the probe creating it does not expire its own listing.
          piStoredCredentialProviders(accountDir)
        ])
      ),
      run: async (
        signal?: AbortSignal,
        runOperation = operation,
        _selectedModels?: readonly string[],
        publish?: AgentModelCatalogProgress
      ): Promise<AgentModelCatalogSuccess> => {
        const operation = runOperation
        const options = { signal }
        assertStructuredAgentResolutionCurrent(operation)
        const release = await checkPiRpcVersion(
          { command, prefixArgs, cwd, env, operation },
          deps.probeVersion ?? ((input) => readAgentCliVersion({ ...input, timeoutMs: null }))
        )
        assertStructuredAgentResolutionCurrent(operation)
        if (release.status === 'tooOld') {
          throw new Error(`pi at ${command} does not run structured chats`)
        }
        const endpointProfile =
          deps.dataDirectory && (await piEndpointProfileLaunch(endpoint.env, deps.dataDirectory))
        const launch = buildPiRpcLaunch({
          command,
          prefixArgs,
          cwd,
          ...piRpcSessionlessEnvironment({ ...env, ...endpoint.env }),
          fullAccess: true,
          tools: piSessionlessToolLimit(release, prefixArgs),
          ...(endpointProfile ? { endpointProfile } : {})
        })
        const success = await runAgentModelCatalogSession(
          () =>
            (deps.connect ?? ((l) => connectPiSessionlessProbe(l, modelCatalogWorkerSpawner())))({
              ...launch,
              args: [...launch.args, '--no-session']
            }),
          async (connection): Promise<AgentModelCatalogSuccess> => {
            let configured: AgentModelCatalogSuccess['configured']
            let unknownProvider = false
            let stateKnown = false
            let models: AgentModelCatalogSuccess['models'] | undefined
            const progress = () => {
              assertStructuredAgentResolutionCurrent(operation)
              if (models?.length) {
                publish?.(
                  { models, origin: 'probe', ...(configured ? { configured } : {}) },
                  stateKnown
                )
              }
            }
            const state = connection
              .request('get_state', undefined, { timeoutMs: null })
              .catch(() => undefined)
              .then((response) => {
                assertStructuredAgentResolutionCurrent(operation)
                const parsed = discoveryStateSchema.safeParse(response)
                stateKnown = parsed.success
                unknownProvider = parsed.success && parsed.data.model?.provider === 'unknown'
                if (parsed.success && parsed.data.model && !unknownProvider) {
                  configured = {
                    model: piModelOptionId(parsed.data.model.provider, parsed.data.model.id),
                    ...(typeof parsed.data.thinkingLevel === 'string' && parsed.data.thinkingLevel
                      ? { effort: parsed.data.thinkingLevel }
                      : {})
                  }
                }
                progress()
              })
            void state.catch(() => {})
            try {
              models = await readPiRpcModelOptions(connection, { timeoutMs: null })
            } catch (error) {
              await state
              if (unknownProvider) {
                throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
              }
              throw error
            }
            progress()
            await state
            assertStructuredAgentResolutionCurrent(operation)
            options.signal?.throwIfAborted()
            if (unknownProvider && models.length === 0) {
              throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
            }
            return { models, origin: 'probe', ...(configured ? { configured } : {}) }
          },
          { label: 'pi', signal: options?.signal, timeoutMs: null }
        )
        if (success.models.length === 0) {
          throw new Error('pi listed no models')
        }
        return success
      }
    }
  }
  return Object.assign<AgentModelCatalogProbe, Pick<AgentModelCatalogProbe, 'resolve'>>(
    async (home, options) =>
      (await resolve(home, '', 'recover', options?.operation)).run(
        options?.signal,
        options?.operation,
        options?.selectedModels,
        options?.publish
      ),
    { resolve }
  )
}
