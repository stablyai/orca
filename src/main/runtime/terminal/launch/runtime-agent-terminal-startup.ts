import { basename } from 'node:path'
import type { RuntimeAccountController } from '../../agent-session/environment/runtime-account-controller'
import { applyRemoteViewerLaunchEnv } from './remote-viewer-launch-env'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  agentLaunchQuotingShell,
  remoteExecutionPlatform,
  type AgentLaunchRuntime
} from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { TerminalCreateOptions } from './terminal-create-options'
import { resolveBareAgentLaunchCommand } from './runtime-agent-launch-resolution'
import {
  buildExecutionHostAgentStartupPlan,
  planExecutionHostStartupWithPromptCandidate
} from '../../../opencode/model-launch/opencode-model-startup-plan'
import { agentPromptRidesLaunchCommand } from '../../../../shared/agent-launch/startup/tui-agent-startup'
import {
  launchHostProvesAgentInFront,
  nameLocalTypedLineShell
} from './agent-launch-typed-line-shell'
import { resolveTerminalStartupCwd } from '../../../../shared/shell/launch/terminal-startup-cwd'
import {
  resolveAgentStartupPlanInputs,
  type AgentStartupPlanInputs
} from '#shared/agent-launch/startup/agent-startup-plan-inputs'
import { withAntigravityAgentViewOnStart } from '../../../antigravity/orca-home/antigravity-cli-settings'
import { agentStartedTelemetry } from '../../../agent-launch/agent-started-telemetry'
import { terminalShellOverrideRefusal } from './terminal-shell-override-host-support'
import { resolvePlainTerminalProjectRuntime } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import {
  agentLaunchPlatformForScope,
  agentLaunchProjectRuntime,
  resolveLocalLaunchRuntime,
  resolveTerminalAgentLaunchRuntime
} from './agent-launch-scope-runtime'
import {
  isQoderLaunchAgent,
  resolveQoderTerminalCommand
} from './qoder-terminal-command-resolution'
import {
  buildShellCommandFromArgv,
  resolveStartupShell,
  tokenizeStartupCommand
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import {
  analyzeAgentChoiceWords,
  permissionOptionInventory
} from '#shared/agent-launch/permissions/agent-permission-args'
import { envCommandPosition } from '#shared/shell/launch/command-environment'
import { CODEX_NATIVE_BASENAME } from '../../../codex/structured/launch/codex-cli-static-wrappers'
import { pathEnvRelativeTo } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { hasControlByte } from '#shared/shell/launch/startup-command-submission'
import { resolveStructuredAgentCommandAsync } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { resolveHostAgentBaseEnvironment } from '../../agent-session/environment/structured-agent-shell-environment'
import { assertTuiAgentLaunchEnabled } from '../../../agent-launch/disabled-agent-launch-refusal'
import { resolveWslHostAgentLaunchInputs } from './wsl-host-agent-terminal-launch'

/** No launch command could be built for a requested `startupAgent`. */
export class AgentLaunchUnbuildableError extends Error {}

type AgentTerminalPlanHost = {
  store: RuntimeStore | null | undefined
  hostIdentity: string
  toSessionOptions: (
    preferences: AgentLaunchPreferences | undefined
  ) => Record<string, SessionOptionValue> | undefined
}

/** Host-planned requested/bare agents use the workspace's resolved runtime; caller-quoted commands keep spawn shell rules unless given their quoting runtime. */
export async function resolveAgentTerminalCreateOptions(
  workspace: TerminalWorkspaceLaunchScope,
  opts: TerminalCreateOptions,
  host: AgentTerminalPlanHost,
  sessionOptions?: Readonly<Record<string, SessionOptionValue>>
): Promise<TerminalCreateOptions> {
  const store = host.store ?? undefined
  // Preserve raw commands such as codex exec; Settings defaults apply only to unmanaged repo-backed bare agents.
  const callerSuppliedLaunch =
    opts.env ||
    opts.launchConfig ||
    opts.launchAgent ||
    opts.startupCommandDelivery ||
    opts.claudeAgentTeamsSourceCommand
  const plannedAgent =
    opts.startupAgent ??
    (!callerSuppliedLaunch && store && opts.command && workspace.repo
      ? resolveBareAgentLaunchCommand({
          command: opts.command,
          settings: store.getSettings(),
          platform: agentLaunchPlatformForScope(store, workspace),
          isRemote: Boolean(workspace.connectionId)
        })
      : null)
  const launchAgent = plannedAgent ?? opts.launchAgent
  // Refuse unsupported requested shells before any return, using the runtime that will spawn this PTY.
  const shellRefusal = terminalShellOverrideRefusal({
    shellOverride: opts.shellOverride,
    connectionId: workspace.connectionId,
    platform: process.platform,
    projectRuntime:
      opts.shellOverride && store
        ? plannedAgent || opts.launchRuntime
          ? agentLaunchProjectRuntime(store, workspace, plannedAgent ?? opts.launchAgent)
          : resolvePlainTerminalProjectRuntime(
              store,
              workspace.id,
              workspace,
              opts.tabId,
              workspace.connectionId
            )
        : undefined,
    cwd: resolveTerminalStartupCwd(workspace.path, opts.cwd) ?? workspace.path,
    workspacePath: workspace.path
  })
  if (shellRefusal) {
    throw shellRefusal
  }
  if (opts.startupAgent) {
    // Missing plans must not fall through to a shell that never becomes ready; supplied commands/resume identities contradict fresh launch plans.
    if (callerSuppliedLaunch || opts.command || opts.resumeProviderSession) {
      throw new Error(
        `startupAgent ${opts.startupAgent} cannot combine with a caller-supplied launch.`
      )
    }
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    assertTuiAgentLaunchEnabled(opts.startupAgent, store.getSettings().disabledTuiAgents)
  }
  if (!launchAgent || !store) {
    return opts
  }
  const runtime = await resolveTerminalAgentLaunchRuntime(
    store,
    workspace,
    launchAgent,
    opts,
    Boolean(plannedAgent)
  )
  const launch =
    plannedAgent && runtime
      ? await buildRuntimeAgentTerminalStartupOptions(
          workspace,
          opts,
          plannedAgent,
          store.getSettings(),
          runtime,
          host,
          sessionOptions
        )
      : opts
  if (!launch.launchAgent) {
    return launch
  }
  const qoderLaunch = await resolveQoderLaunchCommand(launch, workspace, store, runtime)
  return runtime ? { ...qoderLaunch, launchRuntime: runtime } : qoderLaunch
}

/** Desktop-selected account env overrides the launch plan; explicit caller env/accountEnv still wins. */
export function withHostAccountLaunchEnv(
  requested: Pick<TerminalCreateOptions, 'env' | 'accountEnv'>,
  launch: TerminalCreateOptions,
  accountEnv: Readonly<Record<string, string>>
): TerminalCreateOptions {
  if (Object.keys(accountEnv).length === 0) {
    return launch
  }
  return {
    ...launch,
    env: {
      ...launch.env,
      ...accountEnv,
      ...requested.env,
      ...requested.accountEnv
    }
  }
}

/** Only cross a known launcher boundary. A later `-- codex` can be data, e.g. in sh -c. */
function codexRecoveryArgStart(tokens: readonly string[]): number | null {
  let index = basename(tokens[0] ?? '') === 'env' ? envCommandPosition(tokens, 1) : 0
  const program = basename(tokens[index] ?? '')
  if (program === 'node' || program === 'nodejs') {
    index++
    // Node's -C is --conditions, not a directory.
    while (tokens[index] === '-C' || tokens[index] === '--conditions') {
      index += 2
    }
    if (tokens[index] === '--') {
      index++
    }
    const script = tokens[index]
    return script && !script.startsWith('-') && basename(script) === 'codex.js' ? index + 1 : null
  }
  if (program === 'npx') {
    index++
    if (tokens[index] === '-y' || tokens[index] === '--yes') {
      index++
    }
    if (tokens[index] === '--') {
      index++
    }
    return tokens[index] === '@openai/codex' || tokens[index] === 'codex' ? index + 1 : null
  }
  if (program === 'mise' && tokens[index + 1] === 'exec' && tokens[index + 2] === '--') {
    index += 3
  } else if (['sh', 'bash', 'zsh', 'dash'].includes(program)) {
    index++
  }
  const executable = tokens[index]
  return executable &&
    !executable.startsWith('-') &&
    CODEX_NATIVE_BASENAME.test(basename(executable))
    ? index + 1
    : null
}

/** Spell a bare directory ~ as ~/ for the host resolver before parsing loses quotes and escapes. */
function codexRecoveryCommand(command: string): string {
  const parsed = tokenizeStartupCommand(command, 'posix')
  if (!parsed.ok || !parsed.tokens.includes('~')) {
    return command
  }
  const first = codexRecoveryArgStart(parsed.tokens)
  if (first === null) {
    return command
  }
  const args = parsed.tokens.slice(first)
  const inventory = permissionOptionInventory('codex')
  const { roles } = analyzeAgentChoiceWords('codex', args, inventory)
  let result = ''
  let from = 0
  for (const [index, role] of roles.entries()) {
    if (role !== 'value:-C' && role !== 'value:--cd') {
      continue
    }
    // Don't guess if the flag itself follows an option still expecting a value.
    if (inventory.values.has(args[index - 2] ?? '')) {
      continue
    }
    const { start, end } = parsed.spans[first + index]!
    if (command.slice(start, end) === '~') {
      result += `${command.slice(from, end)}/`
      from = end
    }
  }
  return result + command.slice(from)
}

/** Resolve Chat's program and argv before shell quoting. The shell would traverse symlinks before `..`. */
async function resolveCodexChatRecoveryInputs(
  inputs: AgentStartupPlanInputs,
  settings: ReturnType<RuntimeStore['getSettings']>,
  cwd: string,
  signal?: AbortSignal
): Promise<AgentStartupPlanInputs> {
  const configured = settings.agentCmdOverrides?.codex?.trim()
  // A paired host owns its local PTY. Never substitute this machine's paths for an SSH or WSL guest.
  if (
    inputs.isRemote ||
    inputs.platform !== process.platform ||
    inputs.platform === 'win32' ||
    !configured
  ) {
    return inputs
  }
  const env = { ...(await resolveHostAgentBaseEnvironment(settings)), ...inputs.agentEnv }
  const homePath = env.HOME ?? env.USERPROFILE
  const { command, prefixArgs } = await resolveStructuredAgentCommandAsync(
    'codex',
    {
      agentCmdOverrides: { codex: codexRecoveryCommand(configured) },
      agentDefaultEnv: settings.agentDefaultEnv
    },
    {
      ...(homePath ? { homePath } : {}),
      pathEnv: pathEnvRelativeTo(env.PATH ?? env.Path, cwd),
      signal
    }
  )
  const codex = buildShellCommandFromArgv([command, ...prefixArgs], 'posix')
  if (hasControlByte(codex)) {
    throw new AgentLaunchUnbuildableError('Codex command contains terminal control characters.')
  }
  return { ...inputs, cmdOverrides: { ...inputs.cmdOverrides, codex } }
}

async function buildRuntimeAgentTerminalStartupOptions(
  workspace: TerminalWorkspaceLaunchScope,
  opts: TerminalCreateOptions,
  agent: TuiAgent,
  settings: ReturnType<RuntimeStore['getSettings']>,
  runtime: AgentLaunchRuntime,
  host: AgentTerminalPlanHost,
  sessionOptions?: Readonly<Record<string, SessionOptionValue>>
): Promise<TerminalCreateOptions> {
  // Repo display metadata may belong to another host; use the already-resolved PTY route for launch.
  const isRemote = Boolean(workspace.connectionId)
  const forceLine = opts.startupPromptCarry === 'force-line'
  // Create has no live PTY for later prompt delivery; refuse uncarryable text. force-line preserves createAgentSession's clean launch.
  if (opts.startupPrompt && !forceLine && !agentPromptRidesLaunchCommand(agent)) {
    throw new Error(`Agent ${agent} does not take a startup prompt on its launch command.`)
  }
  const scope = {
    inputs: resolveWslHostAgentLaunchInputs(
      await withAntigravityAgentViewOnStart(
        resolveAgentStartupPlanInputs({
          agent,
          settings,
          platform: runtime.platform,
          isRemote,
          ...(opts.agentArgs !== undefined ? { agentArgs: opts.agentArgs } : {}),
          ...(opts.extraAgentArgs !== undefined ? { extraAgentArgs: opts.extraAgentArgs } : {}),
          shell: agentLaunchQuotingShell(runtime),
          sessionOptions: sessionOptions ?? host.toSessionOptions(opts.launchPreferences),
          listedEfforts: opts.launchPreferences?.listedEfforts,
          ...(opts.suppressStartupUpdatePrompt ? { suppressStartupUpdatePrompt: true } : {})
        })
      ),
      opts.env?.PATH
    ),
    prompt: opts.startupPrompt ?? '',
    cwd: resolveTerminalStartupCwd(workspace.path, opts.cwd) ?? workspace.path,
    hostIdentity: host.hostIdentity,
    signal: opts.signal
  }
  if (opts.codexChatRecovery && opts.startupAgent === 'codex' && !scope.prompt) {
    scope.inputs = await resolveCodexChatRecoveryInputs(
      scope.inputs,
      settings,
      scope.cwd,
      opts.signal
    )
  }
  // TEMPORARY (createAgentSession parity, removed with force-line): a draft skips the carry rule.
  const { plan: startupPlan, promptCarried } =
    opts.startupPromptDelivery === 'draft' || forceLine
      ? {
          plan: await buildExecutionHostAgentStartupPlan({
            ...scope,
            promptDelivery: opts.startupPromptDelivery
          }),
          promptCarried: agentPromptRidesLaunchCommand(agent)
        }
      : await planExecutionHostStartupWithPromptCandidate({
          ...scope,
          host: {
            shellName: nameLocalTypedLineShell({
              isRemote,
              ...(runtime.pty.shellOverride ? { shellOverride: runtime.pty.shellOverride } : {})
            }),
            provesAgentInFront: launchHostProvesAgentInFront({
              isRemote,
              launchPlatform: runtime.platform
            })
          }
        })
  if (!startupPlan) {
    // Explicit agents without plans must not become bare shells that never reach readiness.
    if (opts.startupAgent) {
      throw new AgentLaunchUnbuildableError(
        `Could not build launch command for ${opts.startupAgent}.`
      )
    }
    return opts
  }
  const fallbackPrompt =
    forceLine &&
    promptCarried &&
    'followupPrompt' in startupPlan &&
    typeof startupPlan.followupPrompt === 'string'
      ? startupPlan.followupPrompt
      : null
  if (opts.startupPrompt) {
    opts.onStartupPromptCarry?.(promptCarried && !fallbackPrompt)
  }

  // Account routing rides over the plan's own env, as a local launch's auth patch does.
  const env = opts.accountEnv ? { ...startupPlan.env, ...opts.accountEnv } : startupPlan.env
  return {
    ...opts,
    command: startupPlan.launchCommand,
    ...(env ? { env } : {}),
    launchConfig: startupPlan.launchConfig,
    launchAgent: agent,
    ...(startupPlan.sessionOptions ? { appliedSessionOptions: startupPlan.sessionOptions } : {}),
    ...(fallbackPrompt && !opts.onStartupPromptCarry
      ? { startupFollowup: { agent, prompt: fallbackPrompt } }
      : {}),
    startupCommandDelivery: startupPlan.startupCommandDelivery,
    // A bare command the user typed stays out of launch accounting, as before.
    ...(opts.startupAgent ? { telemetry: agentStartedTelemetry(agent, opts.launchSource) } : {})
  }
}

/** Each Qoder agent ships under a primary command and an alias; the launch runs whichever the machine has. */
function resolveQoderLaunchCommand(
  launch: TerminalCreateOptions,
  workspace: TerminalWorkspaceLaunchScope,
  store: RuntimeStore,
  runtime: AgentLaunchRuntime | undefined
): Promise<TerminalCreateOptions> {
  if (!isQoderLaunchAgent(launch.launchAgent)) {
    return Promise.resolve(launch)
  }
  if (workspace.connectionId) {
    return resolveQoderTerminalCommand(launch, {
      connectionId: workspace.connectionId,
      shell: resolveStartupShell(remoteExecutionPlatform(workspace.path))
    })
  }
  const { fact, wsl } = resolveLocalLaunchRuntime(launch, workspace, store, runtime)
  return resolveQoderTerminalCommand(launch, {
    context: wsl ? { wslDistro: wsl.distro } : {},
    shell: agentLaunchQuotingShell(fact)
  })
}

export async function prepareHostAgentTerminalLaunch(
  workspace: TerminalWorkspaceLaunchScope,
  opts: TerminalCreateOptions,
  resolvedLaunch: TerminalCreateOptions,
  accounts: Pick<RuntimeAccountController, 'prepareHostAgentLaunch' | 'hostLaunchEnvFor'>
): Promise<TerminalCreateOptions> {
  // An SSH workspace's shell runs on that machine, where this distro's account paths mean nothing.
  if (workspace.connectionId) {
    return applyRemoteViewerLaunchEnv(resolvedLaunch, opts.terminalImageViewerSupported)
  }
  if (resolvedLaunch.launchAgent) {
    await accounts.prepareHostAgentLaunch(resolvedLaunch.launchAgent)
  }
  const hostLaunchEnv = accounts.hostLaunchEnvFor(resolvedLaunch.launchAgent)
  const launch = withHostAccountLaunchEnv(opts, resolvedLaunch, hostLaunchEnv)
  return applyRemoteViewerLaunchEnv(launch, opts.terminalImageViewerSupported)
}
