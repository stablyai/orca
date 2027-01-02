// General Orca CLI dispatcher, lazy-loaded by `src/cli/index.ts` so lightweight subcommands like
// `orca mcp stdio-bridge` never import command specs, host selectors, or environment stores.
import {
  BOT_GH_COMMAND,
  BOT_GIT_CREDENTIAL_COMMAND
} from '#shared/bots/connectors/bot-github-stand-in-env'
import {
  readInjectedAgentSessionId,
  readInjectedBotToken
} from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { AskSignIn } from './bot-github/bot-gh'
import {
  findCommandSpec,
  isCommandGroup,
  normalizeCommandPositionals,
  parseArgs,
  resolveHelpPath,
  validateCommandAndFlags
} from './arguments/args'
import { specPaths } from './discovery/command-spec'
import { readOrcaCliVersion } from './cli-version'
import { dispatch } from './dispatch/dispatch'
import {
  resolveEnvironmentSelectorForStore,
  resolveHostFlagEnvironmentId
} from './hosts/execution-host-flag'
import { fetchSshTargetSummaries, listSshTargets } from './hosts/host-selector-alternatives'
import {
  describeRemoteServerSelection,
  environmentFlag,
  followUpServerFlag
} from './hosts/remote-server-selection'
// Loaded up front: an app update can replace these files before a waiting command fails.
import { cliErrorCode, reportCliError } from './output/cli-error'
import { RuntimeClientError } from './runtime/connection/types'
import { cliErrorExitCode } from './output/cli-exit-code'
import { printHelp } from './discovery/help'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { RuntimeClient } from './runtime/client'
import { COMMAND_SPECS } from './specs'
import { resolveOrchestrationCliExecutable } from './orchestration/recovery/orchestration-recovery-command'
import { refuseConflictingSessionCallerFlags } from './orchestration/identity/session-caller-flags'
import { dropBorrowedPaneIdentity } from './runtime/claude-background-caller'
import {
  adoptSessionToolCaller,
  isInertAntigravityMcpConnect,
  tradeSessionToolToken
} from './runtime/session-tool-caller'
import { ignoresRemoteSelection } from './dispatch/remote-selection-scope'
import {
  isLocalEnvironmentSelector,
  LOCAL_ENVIRONMENT,
  refuseLocalManagementSelector
} from './hosts/local-environment-selector'
import { CLI_GLOBAL_FLAGS, CLI_GLOBAL_VALUE_FLAGS } from '#shared/cli/cli-argument-boundary'
import {
  closeAdmittedEnvironmentStore,
  useInlineEnvironmentStoreForCli
} from '#shared/remote-runtime/host-store/runtime-environment-store-execution'

const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))

// Defer the runtime graph until after help and validation; await it to keep ctx.client synchronous.
async function loadRuntimeClientClass(): Promise<typeof RuntimeClient> {
  return (await import('./runtime/client.js')).RuntimeClient
}

/** This host's own Orca, whichever server the command names. */
async function loadLocalRuntimeClient(): Promise<RuntimeClient> {
  return new (await loadRuntimeClientClass())(undefined, undefined, null, null)
}

export async function runCliMain(
  argv: string[],
  cwd: string,
  configureExecutable?: (commandPath: readonly string[]) => void
): Promise<void> {
  // Why: version audits use the bundled launcher; Electron intercepts direct binary version flags.
  if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-v')) {
    const version = readOrcaCliVersion()
    if (!version) {
      process.stderr.write('Could not determine the Orca version for this build.\n')
      process.exitCode = 1
      return
    }
    process.stdout.write(`${version}\n`)
    return
  }
  if (argv[0] === 'agent-teams-tmux') {
    configureExecutable?.(['agent-teams-tmux'])
    await runAgentTeamsTmuxShim(argv.slice(1))
    return
  }
  if (argv[0] === BOT_GH_COMMAND || argv[0] === BOT_GIT_CREDENTIAL_COMMAND) {
    await runBotGitHub(argv)
    return
  }
  if (argv[0] === 'claude-teams') {
    if (argv.length === 2 && (argv[1] === '--help' || argv[1] === '-h')) {
      printHelp(COMMAND_SPECS, ['claude-teams'])
      return
    }
    await runClaudeTeams(argv.slice(1), cwd)
    return
  }
  // Why: tools that use orca as BROWSER run it with the URL as the only argument (#21956).
  const commandArgv =
    argv.length === 1 && /^https?:\/\//i.test(argv[0]) ? ['open-url', '--url', argv[0]] : argv
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(commandArgv, COMMAND_PATHS, COMMAND_SPECS)
  )
  const helpPath = resolveHelpPath(parsed) ?? (parsed.commandPath.length === 0 ? [] : null)
  if (helpPath !== null) {
    printHelp(COMMAND_SPECS, helpPath)
    const invalid =
      helpPath.length === 0
        ? [...parsed.flags.entries()].some(
            ([flag, value]) =>
              !CLI_GLOBAL_FLAGS.includes(flag) ||
              (CLI_GLOBAL_VALUE_FLAGS.includes(flag) &&
                (typeof value !== 'string' || value.length === 0))
          )
        : !findCommandSpec(COMMAND_SPECS, helpPath) && !isCommandGroup(COMMAND_SPECS, helpPath)
    if (invalid) {
      process.exitCode = 1
    }
    return
  }
  if (
    parsed.flags.size === 0 &&
    !findCommandSpec(COMMAND_SPECS, parsed.commandPath) &&
    isCommandGroup(COMMAND_SPECS, parsed.commandPath)
  ) {
    printHelp(COMMAND_SPECS, parsed.commandPath)
    return
  }
  const json = parsed.flags.has('json')
  let environmentId: string | undefined
  const localOnly = ignoresRemoteSelection(parsed.commandPath, parsed.flags)
  let onCallersOrca = false

  try {
    // Report invalid commands before runtime lookup can mask them with connection errors.
    validateCommandAndFlags(COMMAND_SPECS, parsed)
    if (isInertAntigravityMcpConnect(parsed.commandPath, parsed.flags, process.env)) {
      const { serveNoTools } = await import('../main/mcp-servers/agent-files/mcp-connect-bridge.js')
      await serveNoTools(readOrcaCliVersion() ?? '0.0.0')
      process.exitCode = 0
      return
    }
    configureExecutable?.(parsed.commandPath)
    const commandSpec = findCommandSpec(COMMAND_SPECS, parsed.commandPath)
    // A local client only: the token names a session on this host.
    await adoptSessionToolCaller(process.env, async (token) =>
      tradeSessionToolToken(await loadLocalRuntimeClient(), token)
    )
    // A shared-tool session may clear or replace stale routing variables from its parent.
    const workerHost = defaultWorkerHost(parsed.commandPath, parsed.flags)
    if (workerHost) {
      parsed.flags.set('on', workerHost)
    }
    onCallersOrca = runsOnCallersOrca(parsed.commandPath, parsed.flags)
    if (workerHost && parsed.flags.has('retry-request')) {
      throw new RuntimeClientError(
        'invalid_argument',
        'The worker host default may have changed. Retry with the original --on <server> or --environment local. Nothing was sent.'
      )
    }
    // Every client below uses the default profile; a foreign pane handle must not reach it.
    if (process.env.ORCA_TERMINAL_HANDLE) {
      const fence = await import('./runtime/connection/runtime-source-fence.js')
      fence.dropForeignTerminalHandle(process.env)
    }
    await dropBorrowedPaneIdentity(process.env, loadLocalRuntimeClient)
    refuseConflictingSessionCallerFlags(commandSpec, parsed.flags)
    await refuseLocalManagementSelector(parsed.commandPath, parsed.flags)
    const RuntimeClientClass = await loadRuntimeClientClass()
    // `--on` runs on the caller's own Orca, which reaches that server; an inherited selection never reroutes it.
    if (
      onCallersOrca &&
      (parsed.flags.has('pairing-code') ||
        (parsed.flags.has('environment') &&
          !isLocalEnvironmentSelector(parsed.flags.get('environment'))))
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--on already names the server; drop --environment. Your own Orca reaches it.'
      )
    }
    const ignoreRemoteSelection = onCallersOrca || localOnly
    const pairingCode = ignoreRemoteSelection ? null : parsed.flags.get('pairing-code')
    const environmentSelector = ignoreRemoteSelection ? null : parsed.flags.get('environment')
    // An explicit local route suppresses ambient ORCA_ENVIRONMENT and pairing codes.
    const explicitLocal = isLocalEnvironmentSelector(environmentSelector)
    if (explicitLocal && typeof pairingCode === 'string') {
      throw new RuntimeClientError(
        'invalid_argument',
        'Use either --pairing-code or --environment, not both.'
      )
    }
    // Eagerly resolve explicit --environment; stale ambient config must not break local-only commands.
    const listSshTargetsForSuggestion = async (): Promise<{ id: string; label: string }[]> =>
      listSshTargets(new RuntimeClientClass(undefined, undefined, null, null))
    const storeEnvironment =
      typeof environmentSelector === 'string' && !explicitLocal
        ? await resolveEnvironmentSelectorForStore(environmentSelector, listSshTargetsForSuggestion)
        : null
    environmentId = storeEnvironment?.id
    // Select the paired connection before constructing the client; reject conflicting environments.
    const hostEnvironmentId = ignoreRemoteSelection
      ? null
      : await resolveHostFlagEnvironmentId(parsed.flags, {
          // SSH targets belong to this machine, even when the missing name was a paired server.
          listSshTargets: listSshTargetsForSuggestion,
          verifySshTargets: async () => {
            const client = await loadLocalRuntimeClient()
            return (await fetchSshTargetSummaries(client)).targets
          },
          pairingCode: typeof pairingCode === 'string' ? pairingCode : null,
          environmentSelector:
            typeof environmentSelector === 'string'
              ? { value: environmentSelector, label: '--environment' }
              : process.env.ORCA_ENVIRONMENT
                ? { value: process.env.ORCA_ENVIRONMENT, label: 'ORCA_ENVIRONMENT' }
                : null
        })
    // Stored host identities use ids, so canonicalize names before any downstream comparison.
    if (hostEnvironmentId !== null) {
      parsed.flags.set('host', `runtime:${hostEnvironmentId}`)
    }
    // null suppresses RuntimeClient's ORCA_PAIRING_CODE / ORCA_ENVIRONMENT default parameters.
    const suppressed = ignoreRemoteSelection || explicitLocal ? null : undefined
    // Explicit hosts and saved environments override inherited pairing codes, never explicit codes.
    const remoteEnvironment = hostEnvironmentId ?? storeEnvironment?.selector ?? suppressed
    const pairingDefault = remoteEnvironment === undefined ? undefined : null
    const remotePairingCode = typeof pairingCode === 'string' ? pairingCode : pairingDefault
    let client: RuntimeClient | undefined
    await dispatch(parsed.commandPath, {
      flags: parsed.flags,
      // Why: local-only handlers must not resolve runtime metadata just to dispatch.
      get client() {
        client ??= new RuntimeClientClass(
          undefined,
          undefined,
          remotePairingCode,
          remoteEnvironment,
          resolveOrchestrationCliExecutable(),
          // A suggested retry must still reach this worker host after the shell default changes.
          // worker-start takes no positional arguments. A bare -- would hide both appended flags.
          workerHost ? [...argv.filter((arg) => arg !== '--'), `--on=${workerHost}`] : argv,
          storeEnvironment !== null
        )
        return client
      },
      cwd,
      json,
      rawArgs: argv
    })
  } catch (error) {
    const worktreeSelector = parsed.flags.get('worktree')
    const repoSelector = parsed.flags.get('repo')
    const terminal = parsed.flags.get('terminal')
    const hostFlag = parsed.flags.get('host')
    const serverFlag = followUpServerFlag(parsed.flags)
    // open --new-window filters the local catalog by host without routing the command to it.
    let worktreeServerFlag = localOnly ? environmentFlag(LOCAL_ENVIRONMENT) : serverFlag
    const on = onCallersOrca ? parsed.flags.get('on') : undefined
    if (
      typeof on === 'string' &&
      typeof worktreeSelector === 'string' &&
      cliErrorCode(error) === 'selector_not_found'
    ) {
      // --on starts here, but the server resolves --worktree. Its saved name may even be "local".
      const server = await resolveEnvironmentSelectorForStore(on.trim(), async () => []).catch(
        () => undefined
      )
      worktreeServerFlag = server ? environmentFlag(server.id) : '--environment <server-id>'
    }
    reportCliError(error, json, {
      commandPath: parsed.commandPath,
      ...(typeof worktreeSelector === 'string' ? { worktreeSelector, worktreeServerFlag } : {}),
      ...(typeof repoSelector === 'string' ? { repoSelector } : {}),
      terminalSelector:
        typeof terminal === 'string' ? { value: terminal, serverFlag, environmentId } : undefined,
      terminalWholeTab: parsed.flags.get('tab') === true,
      remoteServerSelected:
        !isLocalEnvironmentSelector(parsed.flags.get('environment')) &&
        (parsed.flags.has('environment') ||
          parsed.flags.has('pairing-code') ||
          (typeof hostFlag === 'string' && hostFlag.startsWith('runtime:')) ||
          Boolean(process.env.ORCA_ENVIRONMENT?.trim() || process.env.ORCA_PAIRING_CODE?.trim())),
      remoteServer: describeRemoteServerSelection(parsed.flags),
      conciseOrchestration: parsed.commandPath[0] === 'orchestration' && !parsed.flags.has('full')
    })
    process.exitCode = cliErrorExitCode(error, parsed.commandPath)
  }
}

export function runCliExecutable(argv: string[], cwd: string): Promise<void> {
  return runCliMain(argv, cwd, (commandPath) => {
    // Serve supervises a local host; claude-teams supervises its agent child and stays on the worker default.
    if (commandPath[0] !== 'serve') {
      useInlineEnvironmentStoreForCli()
    }
  }).finally(closeAdmittedEnvironmentStore)
}

const ON_CALLERS_ORCA_COMMANDS: ReadonlySet<string> = new Set(['send', 'reply', 'worker-start'])

/** A worker-only default must never redirect a command already aimed at another Run home. */
function defaultWorkerHost(
  commandPath: readonly string[],
  flags: ReadonlyMap<string, string | boolean>
): string | undefined {
  if (
    commandPath[0] !== 'orchestration' ||
    commandPath[1] !== 'worker-start' ||
    flags.has('on') ||
    flags.has('environment') ||
    flags.has('pairing-code') ||
    process.env.ORCA_ENVIRONMENT?.trim() ||
    (process.env.ORCA_PAIRING_CODE ?? process.env.ORCA_REMOTE_PAIRING)?.trim()
  ) {
    return undefined
  }
  const server = process.env.ORCA_WORKER_HOST?.trim()
  return server && !isLocalEnvironmentSelector(server) ? server : undefined
}

function runsOnCallersOrca(
  commandPath: readonly string[],
  flags: ReadonlyMap<string, string | boolean>
): boolean {
  return (
    commandPath[0] === 'orchestration' &&
    ON_CALLERS_ORCA_COMMANDS.has(commandPath[1] ?? '') &&
    flags.has('on')
  )
}

async function runClaudeTeams(argv: string[], cwd: string): Promise<void> {
  try {
    // Forward Claude Code arguments verbatim so new flags work without Orca changes.
    const client = await loadLocalRuntimeClient()
    await dispatch(['claude-teams'], {
      flags: new Map(),
      client,
      cwd,
      json: false,
      rawArgs: argv
    })
  } catch (error) {
    reportCliError(error, false, { commandPath: ['claude-teams'] })
    process.exitCode = 1
  }
}

/** `gh` and git's credential helper in the chats of a bot and its workers; their arguments are gh's and git's own. */
async function runBotGitHub(argv: string[]): Promise<void> {
  try {
    const client = await loadLocalRuntimeClient()
    const botToken = readInjectedBotToken()
    const ask: AskSignIn = async (repository) =>
      botToken || readInjectedAgentSessionId()
        ? (await client.call('bots.github.signIn', { botToken, repository })).result
        : { as: 'computer' }
    if (argv[0] === BOT_GH_COMMAND) {
      const { runBotGh } = await import('./bot-github/bot-gh.js')
      process.exitCode = await runBotGh(argv.slice(1), ask)
    } else {
      const { runBotGitCredential } = await import('./bot-github/bot-git-credential.js')
      await runBotGitCredential(argv[1] ?? '', ask)
    }
  } catch (error) {
    reportCliError(error, false, { commandPath: [argv[0] ?? ''] })
    process.exitCode = 1
  }
}

// Serialized parallel teammate splits/respawns share a per-team queue, so leave headroom past one split.
const AGENT_TEAMS_TMUX_SHIM_TIMEOUT_MS = 30_000

async function runAgentTeamsTmuxShim(argv: string[]): Promise<void> {
  try {
    const client = new (await loadRuntimeClientClass())(undefined, AGENT_TEAMS_TMUX_SHIM_TIMEOUT_MS)
    const response = await client.call<RpcResultByMethod['agentTeams.tmuxCompat']>(
      'agentTeams.tmuxCompat',
      {
        teamId: process.env.ORCA_AGENT_TEAMS_TEAM_ID,
        token: process.env.ORCA_AGENT_TEAMS_TOKEN,
        envPane: process.env.TMUX_PANE,
        cwd: process.cwd(),
        argv
      } satisfies RpcSendParamsExcept<'agentTeams.tmuxCompat', 'teamId' | 'token' | 'envPane'>,
      { timeoutMs: AGENT_TEAMS_TMUX_SHIM_TIMEOUT_MS }
    )
    process.stdout.write(response.result.tmux.stdout)
    process.stderr.write(response.result.tmux.stderr)
    process.exitCode = response.result.tmux.exitCode
  } catch (error) {
    reportCliError(error, false, { commandPath: ['agent-teams-tmux'] })
    process.exitCode = 1
  }
}
