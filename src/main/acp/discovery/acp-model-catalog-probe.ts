import {
  readAgentCliVersion,
  type AgentCliVersionReader
} from '../../agent-launch/preflight/agent-cli-version-probe'
import { observeAcpForkSupport } from '../capabilities/acp-fork-support'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  AgentModelCatalogProgress,
  AgentModelCatalogProbe,
  AgentModelCatalogLookup,
  CatalogEnvironmentStatus
} from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import { acpModelCatalogStampWithConfig } from './acp-model-catalog-input-stamp'
import { withoutLeadingTerminalEscapes } from '../../../shared/json-stream/terminal-escape-prefix'
import {
  runAgentModelCatalogListing,
  runAgentModelCatalogSession
} from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { modelCatalogWorkerSpawner } from '../../native-chat/agent-model-catalog/agent-model-catalog-worker-spawn'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type { ProviderAcquisitionConnection } from '../../provider-process/provider-acquisition-starts'
import { enterAcpListingGate } from './acp-listing-launch-gate'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  createAcpAgentConnection,
  type AcpAgentConnectionOptions
} from '../process/acp-agent-connection'
import { acpConnectionProtocolOptions } from '../launch/acp-client-info'
import { acpRunFolder } from '../launch/acp-private-temp'
import * as discoveryPolicy from './acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { checkAcpLaunchVersion } from '../launch/acp-launch-version'
import { prepareAcpListingLaunchAccount, resolveAcpListingInvocation } from './acp-listing-account'
import { acpLaunchSpecForAccount } from '../launch/acp-launch-command'
import {
  acpProcessCwd,
  notifyAcpAuthObserved,
  type AcpLaunchInvocationDeps
} from '../launch/acp-launch-invocation'
import {
  readSessionModels,
  type AcpModelCatalogConnection,
  type AcpModelCatalogSessionConnection,
  type AcpReadSessionModelsResult
} from './acp-listing-session-models'
import { AcpAgentExitedError } from '../transport/acp-errors'
import { acpListingFailure, signedOutAsUnavailable } from './acp-listing-signed-out'
import { cleanupAcpListingSession } from './acp-listing-session-discard'
import { acpConfiguredSelection } from '../options/acp-new-session-model'
import { sealSharedToolProcessChild } from '../../runtime/agent-session/environment/structured-session-child-env'
import { usesModelSpecificAcpEfforts } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { AntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'

type AcpListingConnect<C> = (
  launch: ProviderProcessLaunch,
  options: AcpAgentConnectionOptions
) => C & ProviderAcquisitionConnection

export type AcpModelCatalogProbeDeps = Omit<AcpLaunchInvocationDeps, 'resolveEnvironment'> & {
  resolveEnvironment: (status?: CatalogEnvironmentStatus) => Promise<Record<string, string>>
  probeVersion?: AgentCliVersionReader
  connect?: AcpListingConnect<AcpModelCatalogConnection>
  connectSession?: AcpListingConnect<AcpModelCatalogSessionConnection>
  runListing?: typeof runAgentModelCatalogListing
  discardExitWaitMs?: number
}

async function readCommandModelListing(input: {
  listing: discoveryPolicy.AcpCommandModelDiscovery
  spec: AcpLaunchSpec
  command: string
  prefixArgs: readonly string[]
  cwd: string
  workspace: string
  env: Readonly<Record<string, string>>
  envToDelete?: readonly string[]
  antigravityChatAuth?: AntigravityChatAuthConfig
  dataDirectory: string
  configInput: discoveryPolicy.AcpModelConfigInput
  runListing?: AcpModelCatalogProbeDeps['runListing']
  signal?: AbortSignal
  assertCurrent: () => void
}) {
  const { listing, spec } = input
  const folder = listing.createListingFolder
    ? await listing.createListingFolder(input.dataDirectory, {
        env: input.env,
        ...(input.antigravityChatAuth ? { antigravityChatAuth: input.antigravityChatAuth } : {})
      })
    : null
  let models: AgentSessionModelOption[]
  try {
    const stdout = await (input.runListing ?? runAgentModelCatalogListing)(
      {
        command: input.command,
        args: [...input.prefixArgs, ...listing.args],
        cwd: input.workspace || input.cwd,
        env: {
          ...input.env,
          ...(folder && listing.envInListingFolder?.(folder.path))
        },
        envToDelete: input.envToDelete
      },
      { site: `${spec.agent}-model-catalog-probe`, signal: input.signal, timeoutMs: null }
    )
    input.assertCurrent()
    models = await discoveryPolicy.applyLazyCommandConfigModelEfforts(
      listing.parse(
        withoutLeadingTerminalEscapes(stdout),
        listing.usesConfigFiles ? input.configInput : undefined
      ),
      spec.modelConfigEfforts,
      input.configInput
    )
  } finally {
    await folder?.remove()
  }
  let configured: { model?: string; effort?: string } | undefined
  if (listing.listingNamesConfiguredModel) {
    const named = models.find((model) => model.isDefault)?.id
    configured = named ? { model: named } : {}
  } else if (spec.configuredModel) {
    configured =
      acpConfiguredSelection(
        spec.dialect,
        await spec.configuredModel(input.env, input.antigravityChatAuth),
        undefined,
        models
      ) ?? {}
  }
  input.assertCurrent()
  return { models, configured }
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
    // Start in home; only explicit chat-folder discovery or custom ACP workspace listings run in workspace.
    const homePath = deps.homePath ?? homedir()
    const cwd = discoveryPolicy.acpListingRunsInWorkspace(accountSpec, workspace)
      ? workspace
      : homePath
    const status = { cachedOnly: lookup !== 'recover', stampPrefix: '' }
    const resolved = await resolveAcpListingInvocation(
      accountSpec,
      accountHome,
      { ...deps, resolveEnvironment: () => deps.resolveEnvironment(status) },
      { lookup, cwd, operation }
    )
    const { command, prefixArgs, env, envToDelete, spec } = resolved
    assertStructuredAgentResolutionCurrent(operation)
    const prepareFolder = discovery.kind === 'session' && discovery.prepareChatFolderListing
    const processCwd = prepareFolder && workspace ? workspace : cwd
    const project =
      prepareFolder && lookup !== 'saved' ? await prepareFolder(processCwd) : undefined
    const stamp = await acpModelCatalogStampWithConfig(spec, {
      command,
      prefixArgs,
      env,
      homePath,
      workspace
    })
    const { configInput } = stamp
    // DSH never learns defaults from chat. Its fallback reuses verified effort menus.
    const prefix = spec.agent === 'dsh' ? '' : status.stampPrefix
    return {
      answerSignIn: spec.signIn?.answered,
      identity: { command, prefixArgs, cwd, workspace },
      inputStamp: prefix + stamp.inputStamp,
      alternateInputStamp: stamp.alternateInputStamp && prefix + stamp.alternateInputStamp,
      stampFolder: stamp.stampFolder,
      joinsFolderListing: stamp.joinsFolderListing,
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
          discoveryPolicy.acpListingDependsOnRelease(discovery),
          deps.probeVersion ?? ((input) => readAgentCliVersion({ ...input, timeoutMs: null }))
        )
        assertStructuredAgentResolutionCurrent(operation)
        const listing = discoveryPolicy.requireAcpModelListingForRelease(
          spec.agent,
          command,
          discovery,
          release
        )
        const coverage = discoveryPolicy.acpListingCoverage(listing, release.version)
        const gate = await enterAcpListingGate(spec.launchGate, signal, accountHome)
        let models: AgentSessionModelOption[] = []
        let attemptedModels: string[] | undefined
        let configured: { model?: string; effort?: string } | undefined
        const authSnapshot = resolved.authSnapshot ?? spec.captureAuthSnapshot?.(resolved)
        try {
          const current = () => assertStructuredAgentResolutionCurrent(operation)
          await prepareAcpListingLaunchAccount(resolved, current)
          const launch = {
            command,
            args: [...prefixArgs, ...spec.args({ fullAccess: false, pluginDirs: [] })],
            cwd: await acpProcessCwd({ spec, cwd: processCwd, env }),
            // A shared tool process started by this listing keeps its environment for later chats.
            ...(spec.sharedToolProcess
              ? sealSharedToolProcessChild(env, envToDelete)
              : { env, envToDelete })
          }
          // Chats send this identity, and some servers list models only to clients they allowlist.
          const connectionOptions = acpConnectionProtocolOptions(spec)
          const run = { label: spec.agent, signal: gate.signal, timeoutMs: null }
          // OMP records every model switch as account usage; starting on the picked model records none.
          const launchedModel =
            spec.launchesWithModel && usesModelSpecificAcpEfforts(spec.agent)
              ? selectedModels?.[0]
              : undefined
          const connectAcp = (target: ProviderProcessLaunch, opts: AcpAgentConnectionOptions) =>
            createAcpAgentConnection(target, opts, modelCatalogWorkerSpawner())
          const commandListing =
            listing.kind === 'command'
              ? listing
              : listing.kind === 'session'
                ? listing.sessionFreeModelListing
                : undefined
          if (commandListing) {
            const listed = await readCommandModelListing({
              listing: commandListing,
              spec,
              command,
              prefixArgs,
              cwd,
              workspace,
              env,
              envToDelete,
              ...(resolved.antigravityChatAuth
                ? { antigravityChatAuth: resolved.antigravityChatAuth }
                : {}),
              dataDirectory: deps.dataDirectory,
              configInput,
              runListing: deps.runListing,
              signal: gate.signal,
              assertCurrent: current
            })
            models = listed.models
            configured = listed.configured
          } else if (listing.kind === 'session') {
            const configEfforts = await discoveryPolicy.readAcpModelConfigEfforts(
              spec.modelConfigEfforts,
              configInput
            )
            current()
            // Remove disposable session storage after the process closes.
            const folderArgs = listing.argsInSessionFolder
            // Without a chat's folder, the account's models list in an empty private one.
            const inPrivateFolder = listing.inPrivateFolder || !workspace
            const listInSession = async (
              model: string | undefined
            ): Promise<AcpReadSessionModelsResult> => {
              const folder =
                folderArgs || inPrivateFolder
                  ? await (listing.createSessionFolder?.(deps.dataDirectory) ??
                      acpRunFolder(join(deps.dataDirectory, 'acp-listing-sessions', spec.agent)))
                  : null
              const sessionCwd = inPrivateFolder && folder ? folder.path : workspace
              const sessionLaunch = project?.launchInSessionFolder
                ? { ...launch, cwd: sessionCwd }
                : launch
              const started: string[] = []
              let listingProcess: ProviderAcquisitionConnection | undefined
              try {
                assertStructuredAgentResolutionCurrent(operation)
                const base = spec.args({ fullAccess: false, pluginDirs: [], model })
                const listed =
                  folderArgs && folder ? await folderArgs(folder.path, base, env, resolved) : base
                const args = [...prefixArgs, ...listed]
                const folderEnv = folder ? listing.envInSessionFolder?.(folder.path) : undefined
                assertStructuredAgentResolutionCurrent(operation)
                const launchedAtMs = Date.now()
                return await runAgentModelCatalogSession(
                  () =>
                    (listingProcess = gate.retain(
                      (deps.connectSession ?? connectAcp)(
                        { ...sessionLaunch, args, env: { ...launch.env, ...folderEnv } },
                        connectionOptions
                      )
                    )),
                  (connection, ready) => {
                    const hooks = discoveryPolicy.acpSessionPublishHooks(publish, coverage)
                    const sessionReady =
                      spec.dialect.effortChangesModel || spec.dialect.probesModelEfforts
                        ? ready
                        : undefined
                    return readSessionModels({
                      spec,
                      listing,
                      connection,
                      workspace: sessionCwd,
                      operation,
                      selectedModels,
                      launchedModel: model,
                      ready: sessionReady,
                      publish: hooks.onProgress,
                      deferred: hooks.deferred,
                      onSessionStarted: gate.onSession(started),
                      authContext: {
                        ...resolved,
                        launchArgs: args,
                        launchCwd: sessionLaunch.cwd,
                        launchedAtMs
                      },
                      configEfforts,
                      confirmListing: project?.confirm
                    })
                  },
                  run
                )
              } finally {
                await cleanupAcpListingSession({
                  agent: spec.agent,
                  listing,
                  accountHome,
                  sessionCwd,
                  launch: { ...sessionLaunch, prefixArgs },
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
            if (result.offlineFallback) {
              coverage.offlineFallback = true
            }
          } else if (listing.kind === 'initialize') {
            models = await runAgentModelCatalogSession(
              () => gate.retain((deps.connect ?? connectAcp)(launch, connectionOptions)),
              async (connection) => {
                const initialized = await connection.initialize()
                assertStructuredAgentResolutionCurrent(operation)
                observeAcpForkSupport(spec.agent, initialized)
                gate.sessionStarted()
                const listed = await listing.read(initialized, connection)
                if (listing.isOfflineFallback?.(initialized)) {
                  coverage.offlineFallback = true
                }
                return listed
              },
              run
            )
            // The listed default replaces one an earlier chat recorded.
            if (listing.listingNamesConfiguredModel) {
              const named = models.find((model) => model.isDefault)?.id
              configured = named ? { model: named } : {}
            }
          }
        } catch (error) {
          throw gate.stopped(acpListingFailure(spec, listing, error))
        } finally {
          gate.leave()
        }
        if (models.length === 0) {
          throw new Error(`${spec.agent} listed no models`)
        }
        notifyAcpAuthObserved(spec, true, resolved, authSnapshot)
        return discoveryPolicy.acpCatalogProbeResult(models, attemptedModels, configured, coverage)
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
