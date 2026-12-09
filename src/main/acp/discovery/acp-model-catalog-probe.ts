import { readAgentCliVersion } from '../../agent-launch/preflight/agent-cli-version-probe'
import { observeAcpForkSupport } from '../capabilities/acp-fork-support'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentCliVersionReader } from '../../agent-launch/preflight/agent-cli-version-probe'
import type {
  AgentModelCatalogProgress,
  AgentModelCatalogProbe,
  AgentModelCatalogLookup
} from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import { acpModelCatalogInputStamp } from './acp-model-catalog-input-stamp'
import {
  runAgentModelCatalogListing,
  runAgentModelCatalogSession
} from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type { ProviderAcquisitionConnection } from '../../provider-process/provider-acquisition-starts'
import { enterAcpListingGate } from './acp-listing-launch-gate'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  createAcpAgentConnection,
  type AcpAgentConnectionOptions
} from '../process/acp-agent-connection'
import { acpClientInfo } from '../launch/acp-client-info'
import { acpRunFolder } from '../launch/acp-private-temp'
import { acpListingDependsOnRelease, acpModelListingForRelease } from './acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { checkAcpLaunchVersion } from '../launch/acp-launch-version'
import { prepareAcpListingAccount } from './acp-listing-account'
import { acpLaunchSpecForAccount } from '../launch/acp-launch-command'
import { acpProcessCwd, type AcpLaunchInvocationDeps } from '../launch/acp-launch-invocation'
import { resolveAcpLaunchInvocation } from '../launch/acp-structured-launch-resolution'
import {
  readSessionModels,
  type AcpModelCatalogConnection,
  type AcpModelCatalogSessionConnection
} from './acp-listing-session-models'
import { AcpAgentExitedError } from '../transport/acp-errors'
import { signedOutAsUnavailable } from './acp-listing-signed-out'
import { cleanupAcpListingSession } from './acp-listing-session-discard'
import { sealSharedToolProcessChild } from '../../runtime/agent-session/environment/structured-session-child-env'
import { usesModelSpecificAcpEfforts } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'

type AcpListingConnect<C> = (
  launch: ProviderProcessLaunch,
  options: AcpAgentConnectionOptions
) => C & ProviderAcquisitionConnection

export type AcpModelCatalogProbeDeps = AcpLaunchInvocationDeps & {
  resolveSavedEnvironment?: () => Promise<Record<string, string>>
  probeVersion?: AgentCliVersionReader
  connect?: AcpListingConnect<AcpModelCatalogConnection>
  connectSession?: AcpListingConnect<AcpModelCatalogSessionConnection>
  runListing?: typeof runAgentModelCatalogListing
  discardExitWaitMs?: number
}

/** Uses the same binary, account and scrubbed environment as chats. */
export function createAcpModelCatalogProbe(
  agentSpec: AcpLaunchSpec,
  deps: AcpModelCatalogProbeDeps
): AgentModelCatalogProbe {
  const resolve = async (
    accountHome: Parameters<AgentModelCatalogProbe>[0],
    workspace: string,
    lookup: AgentModelCatalogLookup = 'recover',
    operation?: StructuredAgentResolutionOperation
  ) => {
    assertStructuredAgentResolutionCurrent(operation)
    // A host install can list differently from Orca's managed one, so the account picks the spec.
    const accountSpec = acpLaunchSpecForAccount(agentSpec, accountHome)
    const discovery = accountSpec.modelDiscovery
    if (discovery.kind === 'unavailable') {
      throw new Error(discovery.reason)
    }
    // Start in home; only explicit chat-folder discovery reads project config.
    const cwd = deps.homePath ?? homedir()
    const { command, prefixArgs, env, envToDelete, antigravityChatAuth, spec } =
      await resolveAcpLaunchInvocation(accountSpec, accountHome, {
        ...deps,
        ...(lookup !== 'recover'
          ? {
              resolveEnvironment: deps.resolveSavedEnvironment ?? deps.resolveEnvironment,
              refreshEnvironmentAfterMiss: undefined
            }
          : {}),
        operation,
        resolveWorkingDirectory: () => cwd
      })
    assertStructuredAgentResolutionCurrent(operation)
    return {
      answerSignIn: spec.signIn?.answered,
      identity: { command, prefixArgs, cwd, workspace },
      inputStamp: await acpModelCatalogInputStamp(accountSpec, {
        command,
        prefixArgs,
        env,
        homePath: cwd,
        workspace
      }),
      run: async (
        signal?: AbortSignal,
        runOperation = operation,
        selectedModels?: readonly string[],
        publish?: AgentModelCatalogProgress
      ) => {
        const operation = runOperation
        assertStructuredAgentResolutionCurrent(operation)
        const release = await checkAcpLaunchVersion(
          spec,
          { command, prefixArgs, cwd, env, operation },
          acpListingDependsOnRelease(discovery),
          deps.probeVersion ?? ((input) => readAgentCliVersion({ ...input, timeoutMs: null }))
        )
        assertStructuredAgentResolutionCurrent(operation)
        if (release.status === 'tooOld') {
          throw new Error(`${spec.agent} at ${command} does not run structured chats`)
        }
        const listing = acpModelListingForRelease(discovery, release.version)
        if (listing === null) {
          throw new Error(`${spec.agent} at ${command} lists its models only through its chats`)
        }
        const gate = await enterAcpListingGate(spec.launchGate, signal, accountHome)
        let models: AgentSessionModelOption[], attemptedModels: string[] | undefined
        let configured: { model?: string; effort?: string } | undefined
        const authSnapshot = spec.captureAuthSnapshot?.({ antigravityChatAuth, env, envToDelete })
        try {
          const current = () => assertStructuredAgentResolutionCurrent(operation)
          await prepareAcpListingAccount(spec, env, antigravityChatAuth, current, envToDelete)
          const launch = {
            command,
            args: [...prefixArgs, ...spec.args({ fullAccess: false, pluginDirs: [] })],
            cwd: await acpProcessCwd({ spec, cwd, env }),
            // A shared tool process started by this listing keeps its environment for later chats.
            ...(spec.sharedToolProcess
              ? sealSharedToolProcessChild(env, envToDelete)
              : { env, envToDelete })
          }
          // Chats send this identity, and some servers list models only to clients they allowlist.
          const connectionOptions = { clientInfo: acpClientInfo(spec) }
          const run = { label: spec.agent, signal: gate.signal, timeoutMs: null }
          // OMP records every model switch as account usage; starting on the picked model records none.
          const launchedModel =
            spec.launchesWithModel && usesModelSpecificAcpEfforts(spec.agent)
              ? selectedModels?.[0]
              : undefined
          if (listing.kind === 'command') {
            const stdout = await (deps.runListing ?? runAgentModelCatalogListing)(
              {
                command,
                args: [...prefixArgs, ...listing.args],
                cwd: workspace || cwd,
                env,
                envToDelete
              },
              { site: `${spec.agent}-model-catalog-probe`, signal: gate.signal, timeoutMs: null }
            )
            models = listing.parse(stdout)
          } else if (listing.kind === 'session') {
            // Remove disposable session storage after the process closes.
            const folderArgs = listing.argsInSessionFolder
            // Without a chat's folder, the account's models list in an empty private one.
            const inPrivateFolder = listing.inPrivateFolder || !workspace
            const listInSession = async (model: string | undefined) => {
              const folder =
                folderArgs || inPrivateFolder
                  ? await (listing.createSessionFolder?.(deps.dataDirectory) ??
                      acpRunFolder(join(deps.dataDirectory, 'acp-listing-sessions', spec.agent)))
                  : null
              const sessionCwd = inPrivateFolder && folder ? folder.path : workspace
              const started: string[] = []
              let listingProcess: ProviderAcquisitionConnection | undefined
              try {
                assertStructuredAgentResolutionCurrent(operation)
                const base = spec.args({ fullAccess: false, pluginDirs: [], model })
                const auth = { env, antigravityChatAuth }
                const listed =
                  folderArgs && folder ? await folderArgs(folder.path, base, env, auth) : base
                const args = [...prefixArgs, ...listed]
                assertStructuredAgentResolutionCurrent(operation)
                return await runAgentModelCatalogSession<
                  AcpModelCatalogSessionConnection,
                  Awaited<ReturnType<typeof readSessionModels>>
                >(
                  () =>
                    (listingProcess = gate.retain(
                      (deps.connectSession ?? spec.connect ?? createAcpAgentConnection)(
                        { ...launch, args },
                        connectionOptions
                      )
                    )),
                  (connection, ready) =>
                    readSessionModels(
                      spec,
                      listing,
                      connection,
                      sessionCwd,
                      operation,
                      selectedModels,
                      model,
                      spec.dialect.effortChangesModel || spec.dialect.probesModelEfforts
                        ? ready
                        : undefined,
                      publish
                        ? (result) => publish({ ...result, origin: 'probe', complete: false }, true)
                        : undefined,
                      publish?.defer && publish.demanded
                        ? {
                            defer: (read, known) =>
                              publish.defer?.(
                                () => ({ ...read(), origin: 'probe', complete: false }),
                                known
                              ),
                            demanded: publish.demanded
                          }
                        : undefined,
                      gate.onSession(started),
                      auth
                    ),
                  run
                )
              } finally {
                await cleanupAcpListingSession({
                  agent: spec.agent,
                  listing,
                  accountHome,
                  sessionCwd,
                  launch: { ...launch, prefixArgs },
                  runListing: deps.runListing,
                  sessionIds: started,
                  listingProcess,
                  folder,
                  hasExited: gate.hasExited,
                  exitWaitMs: deps.discardExitWaitMs,
                  shouldRunDeferred: () => !gate.signal?.aborted
                })
              }
            }
            let result: Awaited<ReturnType<typeof listInSession>>
            try {
              result = await listInSession(launchedModel)
            } catch (error) {
              // OMP exits before ACP on a model it cannot start (a stale `:level` id); list without it.
              if (launchedModel === undefined || !(error instanceof AcpAgentExitedError)) {
                throw error
              }
              assertStructuredAgentResolutionCurrent(operation)
              result = { ...(await listInSession(undefined)), attemptedModels: [launchedModel] }
            }
            models = result.models
            attemptedModels = result.attemptedModels
            configured = result.configured
          } else {
            const connect = deps.connect ?? spec.connect ?? createAcpAgentConnection
            models = await runAgentModelCatalogSession(
              () => gate.retain(connect(launch, connectionOptions)),
              async (connection) => {
                const initialized = await connection.initialize()
                assertStructuredAgentResolutionCurrent(operation)
                observeAcpForkSupport(spec.agent, initialized)
                gate.sessionStarted()
                return listing.read(initialized, connection, workspace || undefined)
              },
              run
            )
          }
        } catch (error) {
          throw gate.stopped(error)
        } finally {
          gate.leave()
        }
        if (models.length === 0) {
          throw new Error(`${spec.agent} listed no models`)
        }
        spec.onAuthObserved?.(true, { antigravityChatAuth, env, envToDelete, authSnapshot })
        return {
          models,
          origin: 'probe' as const,
          ...(models.some((m) => m.supportsFastMode === true) && {
            fastModeSupport: { supported: true as const }
          }),
          ...(attemptedModels ? { attemptedModels } : {}),
          ...(configured ? { configured } : {})
        }
      }
    }
  }
  const probe: AgentModelCatalogProbe = (home, options) =>
    resolve(home, options?.workspacePath ?? '', 'recover', options?.operation).then((resolved) =>
      resolved
        .run(options?.signal, options?.operation, options?.selectedModels, options?.publish)
        .catch(signedOutAsUnavailable(agentSpec.dialect, resolved.answerSignIn))
    )
  return Object.assign(probe, {
    resolve: async (...args: Parameters<typeof resolve>) => {
      const { answerSignIn, ...resolved } = await resolve(...args)
      return {
        ...resolved,
        run: (...runArgs: Parameters<typeof resolved.run>) =>
          resolved.run(...runArgs).catch(signedOutAsUnavailable(agentSpec.dialect, answerSignIn))
      }
    }
  })
}
