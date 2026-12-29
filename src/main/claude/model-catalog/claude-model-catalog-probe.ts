import { claudeModelCatalogInputStamp } from './claude-model-catalog-inputs'
import { withOrcaClaudeChatEntrypoint } from '../../../shared/agent-launch/startup/claude-chat-entrypoint'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS,
  CLAUDE_ULTRACODE_ANY_LEVEL,
  type ClaudeCliLaunch
} from '../cli-capabilities/claude-cli-flag-support'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  buildClaudeModelListArgs,
  CLAUDE_MODEL_LIST_STDIN
} from '../../../shared/agent-session/options/model-catalog/claude-model-list-probe'
import { requireLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { runClaudeBackgroundAttempts } from '../../../shared/text-generation/launch/claude-background-run-isolation'
import {
  claudeLaunchExternalAuth,
  claudeRoutesElsewhere
} from '../structured/startup/claude-external-auth'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { knownCliVersion } from '../../agent-cli-update/agent-cli-installed-version'
import {
  installedManagedAgentCommand,
  installedManagedAgentVersion
} from '../../managed-agent-cli/managed-agent-cli-registry'
import { withPublishedClaudeModels } from './claude-published-models'
import { listedModels } from '../structured/launch/claude-structured-model-catalog'
import { readClaudeCatalogObservation } from './claude-model-catalog-observation'
import type { ClaudeCatalogEndpointProfile } from './claude-model-catalog-endpoint-profile'
import { readClaudeControlResponses } from '../sdk-transport/claude-control-responses'
import { claudeStructuredLaunchArgs } from '../structured/launch/claude-structured-launch-args'
import { AgentModelCatalogUnavailableError } from '../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'
import type { ClaudeLoginCheck } from '../../claude-accounts/runtime-auth/claude-login-renewal-due'
import {
  claudeListingLogin,
  claudeUsesOwnLogin,
  holdListingWithoutOwnLogin,
  skipWhileLoginRenewalDue
} from './claude-listing-login-check'
import { claudeConfigDirEnvPatch } from '../structured/launch/claude-config-dir-pin'
import {
  envWithPathRelativeTo,
  catalogListingDirectory
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  resolveClaudeStructuredInvocation,
  type ClaudeStructuredLaunchPartDeps
} from '../structured/launch/claude-structured-launch-resolution'
import { CLAUDE_DEFAULT_SETTING_SOURCES } from '../structured/launch/claude-discovery-options'
import {
  claudeChildHomePath,
  resolveClaudeChildEnvSources,
  type ClaudeEnvDeps
} from '../structured/launch/claude-structured-child-env'
import type {
  AgentModelCatalogProgress,
  AgentModelCatalogProbe,
  AgentModelCatalogLookup
} from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'

import {
  AgentModelCatalogProbeError,
  runAgentModelCatalogListing
} from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'

export type ClaudeModelCatalogProbeDeps = ClaudeEnvDeps &
  Pick<ClaudeStructuredLaunchPartDeps, 'resolveAuthPolicy' | 'cliFlags'> & {
    /** Existing captured environment only: saved preference reads never recover a missing CLI. */
    resolveSavedEnvironment?: () => Promise<Record<string, string>>
    resolveLaunchArgs?: () => Promise<string[]> | string[]
    /** The endpoint profile Claude's new sessions run on, if any: its env goes on the listing. */
    resolveEndpointProfile?: () => Promise<ClaudeCatalogEndpointProfile | undefined>
    /** Test seam; production runs the shared supervised listing. */
    runListing?: typeof runAgentModelCatalogListing
  }

const NAMES_MODELS = ['availableModels', 'deniedModels', 'modelPicker', 'modelOverrides']

function listingFailure(error: unknown) {
  if (error instanceof AgentModelCatalogProbeError) {
    return error
  }
  throw error
}

const failedExit = (outcome: string | AgentModelCatalogProbeError) =>
  outcome instanceof AgentModelCatalogProbeError && outcome.reason === 'exit'
    ? outcome.failedExit
    : undefined

// Use the session's binary, environment and account for one-shot control requests.
export async function runClaudeListing(
  deps: ClaudeModelCatalogProbeDeps,
  request: {
    accountHomePath: string
    stdin: string
    partialOutput?: { ready: (stdout: string) => boolean; timeoutMs: number }
    strictMcpInput?: (
      env: NodeJS.ProcessEnv,
      args: readonly string[],
      login?: ClaudeLoginCheck
    ) => Promise<string>
    site: string
    cwd?: string
    signal?: AbortSignal
    isCurrent?: () => boolean
    /** Flags that decide what this CLI loads (a chat's discovery options), read for the resolved CLI. */
    discovery?: (launch: ClaudeCliLaunch) => Promise<readonly string[]>
  }
): Promise<string> {
  // Explicitly pinning the default directory changes the CLI's Keychain identity.
  const { command, prefixArgs, env } = await waitForPromiseWithSignal(
    resolveClaudeStructuredInvocation({ ...deps, signal: request.signal }, (base) => ({
      ...base,
      ...claudeConfigDirEnvPatch(request.accountHomePath, { env: base })
    })),
    request.signal
  )
  const launch = { command, prefixArgs, cwd: request.cwd ?? process.cwd(), env }
  const discover = request.discovery?.(launch)
  const discoveryArgs = discover ? await waitForPromiseWithSignal(discover, request.signal) : []
  const login = await skipWhileLoginRenewalDue(env, request.signal)
  const run = async (strictMcp: boolean) => {
    const extra =
      strictMcp && request.strictMcpInput
        ? await request.strictMcpInput(env, discoveryArgs, login)
        : ''
    const args = buildClaudeModelListArgs(strictMcp, discoveryArgs)
    request.signal?.throwIfAborted()
    if (request.isCurrent && !request.isCurrent()) {
      throw new Error('Listing context retired')
    }
    return (deps.runListing ?? runAgentModelCatalogListing)(
      {
        command,
        args: [...prefixArgs, ...args, ...discoveryArgs],
        stdin: request.stdin + extra,
        ...(request.cwd ? { cwd: request.cwd } : {})
      },
      {
        site: request.site,
        partialOutput: extra ? request.partialOutput : undefined,
        inheritedEnv: withOrcaClaudeChatEntrypoint(env, process.platform),
        signal: request.signal
      }
    )
  }
  const result = await runClaudeBackgroundAttempts({
    agentId: 'claude',
    run: (strictMcp) => run(strictMcp).catch(listingFailure),
    failedExit
  })
  if (result instanceof AgentModelCatalogProbeError) {
    throw result
  }
  return result
}

// List models and settings with the same resolved executable, environment and account as sessions.
export function createClaudeModelCatalogProbe(
  deps: ClaudeModelCatalogProbeDeps
): AgentModelCatalogProbe {
  const resolve = async (
    accountHome: Parameters<AgentModelCatalogProbe>[0],
    cwd?: string,
    lookup: AgentModelCatalogLookup = 'recover',
    operation?: StructuredAgentResolutionOperation,
    launchDirectory = cwd
  ) => {
    assertStructuredAgentResolutionCurrent(operation)
    const launchArgs = cwd ? ((await deps.resolveLaunchArgs?.()) ?? []) : []
    assertStructuredAgentResolutionCurrent(operation)
    const launchDeps = {
      ...deps,
      operation,
      ...(lookup !== 'recover'
        ? { resolveInheritedEnv: deps.resolveSavedEnvironment ?? deps.resolveInheritedEnv }
        : {}),
      ...(lookup === 'recover' ? {} : { refreshEnvironmentAfterMiss: undefined }),
      ...(launchDirectory ? { resolveWorkingDirectory: () => launchDirectory } : {})
    }
    const sources = await resolveClaudeChildEnvSources(launchDeps)
    assertStructuredAgentResolutionCurrent(operation)
    const configuredArgs = claudeStructuredLaunchArgs(launchArgs, claudeChildHomePath(sources))
    const userArgs = [
      ...Object.entries(configuredArgs.extraArgs).flatMap(([key, value]) =>
        value === null ? [`--${key}`] : [`--${key}`, value]
      ),
      ...configuredArgs.additionalDirectories.flatMap((directory) => ['--add-dir', directory])
    ]
    const argsFor = (strictMcp: boolean, settingScopes: readonly string[]) => [
      ...buildClaudeModelListArgs(strictMcp, userArgs),
      '--setting-sources',
      settingScopes.join(','),
      ...userArgs
    ]
    const endpoint = await deps.resolveEndpointProfile?.()
    const configDir = requireLegacyAgentSessionAccountHome(accountHome).path
    const { command, prefixArgs, env, account } = await resolveClaudeStructuredInvocation(
      launchDeps,
      (base) => ({
        ...base,
        ...claudeConfigDirEnvPatch(configDir, { env: base }),
        ...endpoint?.env
      }),
      sources
    )
    assertStructuredAgentResolutionCurrent(operation)
    // A command line that may name files relative to the chat's folder runs there, reading only
    // user settings so the project's settings never narrow the account's list; so does one
    // without a folder, which runs wherever Orca was started.
    const listIn = catalogListingDirectory(
      command,
      [...prefixArgs, ...userArgs],
      cwd,
      launchDirectory
    )
    const settingSources = cwd && listIn === cwd ? CLAUDE_DEFAULT_SETTING_SOURCES : ['user']
    const args = argsFor(true, settingSources)
    const settings: (Record<string, unknown> | null)[] = []
    let file: string | null = null
    const inputStamp = await claudeModelCatalogInputStamp({
      command,
      prefixArgs,
      cwd: listIn ?? process.cwd(),
      env: launchDirectory ? envWithPathRelativeTo(env, launchDirectory) : env,
      configDir,
      settings: configuredArgs.extraArgs.settings,
      onSettings: (text) => settings.push(parseJsonObject(withoutByteOrderMark(text))),
      onExecutable: (identity) => (file = identity && JSON.stringify(identity))
    })
    // Settings Orca can't read, or a --settings file (no stamp), may limit the models or the route.
    const ownModels =
      inputStamp === undefined ||
      settings.some((own) => !own || NAMES_MODELS.some((key) => own[key] !== undefined)) ||
      claudeRoutesElsewhere({
        launch: claudeLaunchExternalAuth(env),
        settings: { effective: { env: Object.assign({}, ...settings.map((own) => own?.env)) } }
      })
    return {
      inputStamp,
      withPublished: ownModels
        ? undefined
        : (listed: AgentModelCatalogSuccess['models']) =>
            withPublishedClaudeModels(
              listed,
              command === installedManagedAgentCommand('claude')
                ? installedManagedAgentVersion('claude')
                : knownCliVersion(command, file)
            ),
      identity: {
        command,
        prefixArgs,
        args,
        cwd: listIn,
        overlay: Object.entries(sources.overlay ?? {}).sort()
      },
      run: async (
        signal?: AbortSignal,
        runOperation = operation,
        _selectedModels?: readonly string[],
        publish?: AgentModelCatalogProgress
      ): Promise<AgentModelCatalogSuccess> => {
        assertStructuredAgentResolutionCurrent(runOperation)
        signal?.throwIfAborted()
        // Read beside the listing, whose own replies never name the CLI's version.
        let ultracodeAtAnyLevel = false
        const versionRead = deps.cliFlags
          ?.check(
            CLAUDE_ULTRACODE_ANY_LEVEL,
            { command, prefixArgs, cwd: listIn ?? process.cwd(), env },
            CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS
          )
          .then(
            (fact) => {
              ultracodeAtAnyLevel = fact === 'supported'
            },
            () => {}
          )
        const { env: listingEnv, deferred } = await claudeListingLogin(
          env,
          JSON.stringify([command, prefixArgs, args, listIn, configDir]),
          signal
        )
        const outcome = await runClaudeBackgroundAttempts({
          agentId: 'claude',
          run: (strictMcp) => {
            assertStructuredAgentResolutionCurrent(runOperation)
            signal?.throwIfAborted()
            const requests = [
              'orca-model-discovery',
              'orca-model-settings',
              'orca-signin-discovery'
            ]
            const settled = new Set<string>()
            const replies = new Map<string, unknown>()
            let incomplete: string[] = []
            return (deps.runListing ?? runAgentModelCatalogListing)(
              {
                command,
                args: [...prefixArgs, ...argsFor(strictMcp, settingSources)],
                ...(listIn ? { cwd: listIn } : {}),
                stdin: `${CLAUDE_MODEL_LIST_STDIN}${JSON.stringify({ type: 'control_request', request_id: 'orca-model-settings', request: { subtype: 'get_settings' } })}\n${JSON.stringify({ type: 'control_request', request_id: 'orca-signin-discovery', request: { subtype: 'initialize' } })}\n`
              },
              {
                site: 'claude-model-catalog-probe',
                // The listing runs from the account folder; relative PATH entries still mean the chat's.
                inheritedEnv: withOrcaClaudeChatEntrypoint(
                  launchDirectory ? envWithPathRelativeTo(listingEnv, launchDirectory) : listingEnv,
                  process.platform
                ),
                signal,
                timeoutMs: null,
                onOutput: (chunk) => {
                  const lines = chunk.split('\n')
                  incomplete.push(lines[0])
                  if (lines.length === 1) {
                    return
                  }
                  const stdout = [incomplete.join(''), ...lines.slice(1, -1)].join('\n')
                  incomplete = [lines.at(-1)!]
                  const previous = settled.size
                  for (const [id, value] of readClaudeControlResponses(stdout, (id) => {
                    if (requests.includes(id)) {
                      settled.add(id)
                    }
                  })) {
                    if (requests.includes(id)) {
                      replies.set(id, value)
                    }
                  }
                  if (
                    !deferred &&
                    settled.size > previous &&
                    listedModels(replies.get('orca-model-discovery')).length > 0
                  ) {
                    const observation = readClaudeCatalogObservation(
                      replies,
                      env,
                      account,
                      ultracodeAtAnyLevel
                    )
                    publish?.(observation, observation.accountKnown)
                  }
                },
                completeOutput: () => requests.every((id) => settled.has(id))
              }
            ).catch(listingFailure)
          },
          failedExit
        })
        if (outcome instanceof AgentModelCatalogProbeError) {
          if (outcome.executableMissing) {
            throw new AgentModelCatalogUnavailableError({ reason: 'cliMissing' })
          }
          if (deferred) {
            signal?.throwIfAborted()
            holdListingWithoutOwnLogin(deferred.launch)
            throw deferred.error
          }
          throw outcome
        }
        const replies = readClaudeControlResponses(outcome)
        if (deferred && !claudeUsesOwnLogin(replies.get('orca-signin-discovery'))) {
          holdListingWithoutOwnLogin(deferred.launch)
          throw deferred.error
        }
        await (versionRead && waitForPromiseWithSignal(versionRead, signal))
        return readClaudeCatalogObservation(replies, env, account, ultracodeAtAnyLevel)
      }
    }
  }
  return Object.assign<
    AgentModelCatalogProbe,
    Pick<AgentModelCatalogProbe, 'resolve' | 'resolveLegacy'>
  >(
    async (home, options) =>
      (
        await resolve(
          home,
          options?.cwd ?? options?.workspacePath ?? process.cwd(),
          'recover',
          options?.operation
        )
      ).run(options?.signal, options?.operation, options?.selectedModels, options?.publish),
    {
      resolve,
      resolveLegacy: (home, operation, lookup) => resolve(home, undefined, lookup, operation)
    }
  )
}
