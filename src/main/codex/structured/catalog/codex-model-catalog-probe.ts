import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { parseEnv } from 'node:util'
import { codexStructuredLaunchArgs } from '../launch/codex-structured-launch-args'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import {
  catalogListingDirectory,
  envWithPathRelativeTo
} from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import { AgentModelCatalogUnavailableError } from '../../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'
import { modelCatalogWorkerSpawner } from '../../../native-chat/agent-model-catalog/agent-model-catalog-worker-spawn'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { isMissingProviderExecutable } from '../../../provider-process/provider-executable-missing'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import {
  isCodexMethodNotFoundError,
  runCodexAppServerSession
} from '../../app-server/codex-app-server-session'
import { fetchCodexModelCatalogListing } from './codex-structured-model-catalog'
import {
  classifyCodexAccountRead,
  isCodexOfflineBundledFallback,
  readCodexModelsCacheStat,
  type CodexAccountReadKind
} from './codex-models-cache-freshness'
import {
  codexProjectConfigIsolationArgs,
  createCodexCatalogInputStamper
} from './codex-project-config-isolation'
import {
  applyCodexConfiguredLaunchDefaults,
  readCodexHomeFile
} from '../launch/codex-configured-launch-defaults'
import {
  resolveCodexStructuredInvocation,
  type CodexStructuredInvocationDeps
} from '../launch/codex-structured-launch-resolution'
import { observeCodexCatalogCliVersion } from '../launch/codex-launched-cli-freshness'
import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type {
  AgentModelCatalogProgress,
  AgentModelCatalogProbe,
  AgentModelCatalogLookup
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from '../../../native-chat/agent-model-catalog/agent-model-catalog-entry'

export type CodexModelCatalogProbeDeps = CodexStructuredInvocationDeps & {
  /** Saved preference reads must not attempt CLI recovery. */
  resolveSavedEnvironment?: () => Promise<NodeJS.ProcessEnv>
  resolveEnv?: () => Record<string, string>
  resolveLaunchArgs?: () => Promise<string[]> | string[]
  resolveAccountKind?: (home: string) => AgentSessionAccountKind | undefined
  /** Match launch-time home sync so probes use the same login and config. */
  prepareHome?: (home: string) => boolean | void | Promise<boolean | void>
  runSession?: typeof runCodexAppServerSession
  now?: () => number
}

function definedEnv(env: NodeJS.ProcessEnv | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

// Share launch invocation resolution so probes list models with the session's binary, environment and account.
export function createCodexModelCatalogProbe(
  deps: CodexModelCatalogProbeDeps
): AgentModelCatalogProbe {
  const resolve = async (
    accountHome: Parameters<AgentModelCatalogProbe>[0],
    cwd?: string,
    lookup: AgentModelCatalogLookup = 'recover',
    operation?: StructuredAgentResolutionOperation,
    launchDirectory = cwd
  ) => {
    assertStructuredAgentResolutionCurrent(operation)
    const accountHomePath = requireLegacyAgentSessionAccountHome(accountHome).path
    const overlay = overlayEnvironmentVariables({}, deps.resolveEnv?.(), process.platform)
    const readEnvironment =
      lookup !== 'recover'
        ? (deps.resolveSavedEnvironment ?? deps.resolveEnvironment)
        : deps.resolveEnvironment
    const { command, prefixArgs, environment } = await resolveCodexStructuredInvocation({
      ...deps,
      operation,
      resolveEnvironment: async () =>
        overlayEnvironmentVariables((await readEnvironment?.()) ?? {}, overlay, process.platform),
      ...(lookup === 'recover' ? {} : { refreshEnvironmentAfterMiss: undefined }),
      ...(launchDirectory ? { resolveWorkingDirectory: () => launchDirectory } : {})
    })
    assertStructuredAgentResolutionCurrent(operation)
    const userArgs = [
      ...prefixArgs,
      ...(cwd ? codexStructuredLaunchArgs((await deps.resolveLaunchArgs?.()) ?? []) : [])
    ]
    // A command line that may name files relative to the chat's folder runs there, with that
    // folder untrusted so its project config never replaces the account's list. No root markers
    // keep Codex from reading a repo above the listing's folder, unless managed config sets its own.
    const listIn = catalogListingDirectory(command, userArgs, cwd, launchDirectory)
    const args = [
      ...userArgs,
      ...(listIn && listIn !== cwd ? await codexProjectConfigIsolationArgs(listIn) : []),
      '-c',
      'project_root_markers=[]',
      ...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS
    ]
    assertStructuredAgentResolutionCurrent(operation)
    // The listing runs from the account folder; relative PATH entries still mean the chat's folder.
    const env = {
      ...(launchDirectory
        ? envWithPathRelativeTo(definedEnv(environment), launchDirectory)
        : definedEnv(environment)),
      CODEX_HOME: accountHomePath
    }
    const stamper = await createCodexCatalogInputStamper({
      command,
      prefixArgs,
      cwd,
      listIn,
      launchDirectory,
      env,
      environment,
      accountHomePath,
      accountKind: deps.resolveAccountKind?.(accountHomePath)
    })
    return {
      inputStamp: stamper.initialStamp,
      identity: { command, args, cwd: listIn, overlay: Object.entries(overlay).sort() },
      run: async (
        signal?: AbortSignal,
        runOperation = operation,
        _selectedModels?: readonly string[],
        publish?: AgentModelCatalogProgress
      ): Promise<AgentModelCatalogSuccess> => {
        const checkActive = () => {
          assertStructuredAgentResolutionCurrent(runOperation)
          signal?.throwIfAborted()
        }
        checkActive()
        let configMirrorIncomplete = (await deps.prepareHome?.(accountHomePath)) === false
        checkActive()
        if (stamper.isManagedAccount && deps.prepareHome && !configMirrorIncomplete) {
          const postPrepareStamp = await stamper.stampAfterPrepare()
          if (postPrepareStamp !== null) {
            publish?.observePreparedStamp?.(postPrepareStamp)
          } else {
            configMirrorIncomplete = true
          }
          checkActive()
        }
        const spawn = modelCatalogWorkerSpawner()
        const codexSpawn = spawn
          ? (program: string, spawnArgs: string[], options: Record<string, unknown>) =>
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches spawnCodexAppServerProcess.
              spawn({ program, args: spawnArgs, ...options } as ProcessSpec)
          : undefined
        const run: typeof runCodexAppServerSession =
          deps.runSession ?? ((inv, body) => runCodexAppServerSession(inv, body, codexSpawn))
        const successFromListing = (
          listing: Awaited<ReturnType<typeof fetchCodexModelCatalogListing>>,
          unavailable: AgentModelCatalogSuccess['unavailable']
        ): AgentModelCatalogSuccess => ({
          models: cwd
            ? listing.models
            : applyCodexConfiguredLaunchDefaults(listing.models, {
                model: listing.configured?.model ?? null,
                effort: listing.configured?.effort ?? null,
                ...(listing.configured?.serviceTier
                  ? { serviceTier: listing.configured.serviceTier }
                  : {})
              }),
          complete: listing.complete !== false,
          ...(listing.canPersistVerification === false || configMirrorIncomplete
            ? { canPersistVerification: false }
            : {}),
          ...(cwd && listing.configured ? { configured: listing.configured } : {}),
          origin: 'probe',
          ...(unavailable ? { unavailable } : {})
        })
        // Codex lets its home's .env replace what it inherits, except names starting with CODEX_.
        const envFile = Object.fromEntries(
          Object.entries(
            parseEnv(await readCodexHomeFile(accountHomePath, '.env').catch(() => ''))
          ).filter(([name]) => !name.toUpperCase().startsWith('CODEX_'))
        )
        const cacheBefore = await readCodexModelsCacheStat(accountHomePath)
        checkActive()
        const { listing, unavailable, accountKnown, accountRead } = await run(
          {
            command,
            args,
            ...(listIn ? { cwd: listIn } : {}),
            cliPath: command,
            env,
            timeoutMs: null,
            ...(signal ? { signal } : {})
          },
          async (rpc) => {
            observeCodexCatalogCliVersion(
              { command, prefixArgs, cwd: listIn ?? launchDirectory ?? process.cwd() },
              rpc.initializeResult
            )
            let latest: Awaited<ReturnType<typeof fetchCodexModelCatalogListing>> | undefined
            let accountKnown = false
            let accountRead: CodexAccountReadKind = 'unknown'
            let unavailable: AgentModelCatalogSuccess['unavailable']
            const observe = (next: NonNullable<typeof latest>) => {
              assertStructuredAgentResolutionCurrent(runOperation)
              latest = next
              // Keep progress incomplete until account/read and models_cache.json settle.
              // Signed out counts only once config shows that nothing runs without the login.
              publish?.(
                { ...successFromListing(next, undefined), complete: false },
                accountKnown && !unavailable
              )
            }
            const account = rpc
              .request('account/read', { refreshToken: false }, { timeoutMs: null })
              .then(
                (response: unknown) => {
                  assertStructuredAgentResolutionCurrent(runOperation)
                  accountRead = classifyCodexAccountRead(response)
                  if (
                    typeof response === 'object' &&
                    response !== null &&
                    !Array.isArray(response) &&
                    'account' in response
                  ) {
                    accountKnown = true
                    if (accountRead === 'notSignedIn') {
                      const kind = deps.resolveAccountKind?.(accountHomePath)
                      unavailable = { reason: 'notSignedIn', ...(kind ? { account: kind } : {}) }
                    }
                  }
                  if (latest) {
                    observe(latest)
                  }
                },
                (error: unknown) => {
                  accountRead = isCodexMethodNotFoundError(error) ? 'unknown' : 'rpcError'
                }
              )
            void account.catch(() => {})
            let listing = await fetchCodexModelCatalogListing({
              connection: rpc,
              cwd,
              modelProfileFiles: stamper.modelProfileFiles,
              env: overlayEnvironmentVariables(env, envFile, process.platform),
              operation: runOperation,
              timeoutMs: null,
              publish: observe
            }).catch(async (error: unknown) => {
              await account
              if (unavailable) {
                throw new AgentModelCatalogUnavailableError(unavailable)
              }
              throw error
            })
            await account
            if (unavailable && listing.signedOutModels?.length) {
              const { configured, signedOutModels: models } = listing
              listing = {
                ...listing,
                models,
                // OpenAI's default is not among them.
                configured: models.some(({ isDefault }) => isDefault) ? configured : undefined,
                // A key can go without a file changing, so a restart asks again.
                canPersistVerification: false
              }
              unavailable = undefined
              accountRead = 'custom'
            }
            return { listing, unavailable, accountKnown, accountRead }
          }
        ).catch((error: unknown) => {
          if (isMissingProviderExecutable(error, command)) {
            throw new AgentModelCatalogUnavailableError({ reason: 'cliMissing' })
          }
          throw error
        })
        assertStructuredAgentResolutionCurrent(runOperation)
        if (listing.models.length === 0) {
          if (unavailable) {
            throw new AgentModelCatalogUnavailableError(unavailable)
          }
          throw new Error('codex app-server listed no models')
        }
        const cacheAfter = await readCodexModelsCacheStat(accountHomePath)
        assertStructuredAgentResolutionCurrent(runOperation)
        const offlineFallback = isCodexOfflineBundledFallback({
          accountRead,
          usesLocalModelCatalog: listing.usesLocalModelCatalog === true,
          cacheBefore,
          cacheAfter,
          now: (deps.now ?? Date.now)()
        })
        return {
          ...successFromListing(listing, unavailable),
          accountKnown,
          ...(offlineFallback ? { offlineFallback: true as const } : {})
        }
      }
    }
  }
  return Object.assign<
    AgentModelCatalogProbe,
    Pick<AgentModelCatalogProbe, 'resolve' | 'resolveLegacy'>
  >(
    async (home, options) =>
      (await resolve(home, options?.cwd ?? process.cwd(), 'recover', options?.operation)).run(
        options?.signal,
        options?.operation,
        options?.selectedModels,
        options?.publish
      ),
    {
      resolve,
      resolveLegacy: (home, operation, lookup) => resolve(home, undefined, lookup, operation)
    }
  )
}
