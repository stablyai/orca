import {
  normalizeCustomAcpAgents,
  resolveCustomAcpAgentSelector
} from '#shared/acp/custom-acp-agents'
import {
  customCliFocusWarning,
  mergeLaunchWarnings
} from '#shared/agent-launch/custom-agent-focus-warning'
import {
  buildCustomCliStartupPlan,
  normalizeCustomCliAgents,
  resolveCustomCliAgentSelector,
  toPublicCustomCliTerminal
} from '#shared/agent-launch/custom-cli-agents'
import {
  executionRuntimePlatform,
  remoteExecutionPlatform,
  type AgentLaunchRuntime
} from '#shared/agent-launch/startup/agent-launch-runtime'
import {
  resolveStartupShell,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import {
  resolveAvailableWindowsTerminalShell,
  resolveWindowsShellStartupFamily
} from '#shared/shell/launch/windows-terminal-shell'
import { resolveLocalWindowsTerminalRuntimeOptions } from '#shared/shell/launch/local-windows-terminal-runtime'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { CustomCliAgentLaunchParams } from '#shared/rpc-contract/agent-launch/custom-cli-agent-launch-params'
import { homedir } from 'node:os'
import { InvalidArgumentError } from '../../rpc/core'
import { selectCreatedLaunchTabForCaller } from '../../rpc/methods/agent-launch/agent-launch-caller-selection'
import { getSshConnectionManager } from '../../../ssh/targets/ssh-target-registry'
import { detectRemoteHostPlatform } from '../../../ssh/remote-host/ssh-remote-platform-detection'
import {
  isWindowsRemoteHost,
  normalizeRemoteHome,
  validateRemoteHome
} from '../../../ssh/remote-host/ssh-remote-platform'
import { readRemoteHomeCommand } from '../../../ssh/remote-exec/ssh-remote-commands'
import { execCommand } from '../../../ssh/remote-exec/remote-exec-command'
import { resolveCustomCliPromptScriptTarget } from '../../workspaces/startup/custom-cli-prompt-readiness'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { resolvePlainTerminalProjectRuntime } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import type { LocalPtySettings } from '../../../workspaces/execution-host/local-project-runtime-pty-options'
import type { LocalWindowsTerminalRuntimeOptions } from '#shared/shell/launch/local-windows-terminal-runtime'
import { isGitBashAvailableAsync } from '../../../pty/shell-startup/git-bash'

const CUSTOM_CLI_PROMPT_READY_TIMEOUT_MS = 20_000
// Bound prompt readiness so the handler's full reply finishes well inside the CLI's 60s reply limit.
const CUSTOM_CLI_HOST_LAUNCH_BUDGET_MS = 45_000

type CustomCliLaunchShell = {
  platform: NodeJS.Platform
  shell: AgentStartupShell
  launchRuntime?: AgentLaunchRuntime
}

async function resolveCustomCliLaunchShell(
  settings: LocalPtySettings | undefined,
  store: RuntimeStore,
  scope: TerminalWorkspaceLaunchScope
): Promise<CustomCliLaunchShell> {
  if (scope.connectionId) {
    const platform = remoteExecutionPlatform(scope.path)
    return { platform, shell: resolveStartupShell(platform, undefined) }
  }
  const projectRuntime = resolvePlainTerminalProjectRuntime(
    store,
    physicalWorkspaceOf(scope.id),
    scope,
    undefined,
    scope.connectionId
  )
  const platform = executionRuntimePlatform(projectRuntime, scope.path, process.platform)
  if (process.platform !== 'win32') {
    const pty: LocalWindowsTerminalRuntimeOptions = {
      shellOverride: settings?.terminalDefaultShell || undefined,
      terminalWindowsWslDistro: null
    }
    return {
      platform,
      shell: resolveStartupShell(platform, undefined),
      launchRuntime: { platform, pty }
    }
  }
  const gitBashAvailable = await isGitBashAvailableAsync()
  const basePty = resolveLocalWindowsTerminalRuntimeOptions({
    requestedShellOverride: undefined,
    settings,
    projectRuntime
  })
  const pty: LocalWindowsTerminalRuntimeOptions = {
    shellOverride:
      resolveAvailableWindowsTerminalShell(basePty.shellOverride, gitBashAvailable) ?? undefined,
    terminalWindowsWslDistro: basePty.terminalWindowsWslDistro
  }
  return {
    platform,
    shell:
      platform === 'win32'
        ? resolveWindowsShellStartupFamily(pty.shellOverride)
        : resolveStartupShell(platform, undefined),
    launchRuntime: { platform, pty }
  }
}

async function deliverCustomCliPromptAfterStart(
  runtime: OrcaRuntimeService,
  handle: string,
  text: string,
  timeoutMs: number,
  expectedScript: string,
  signal?: AbortSignal
): Promise<{ promptDelivered: boolean; warning?: string }> {
  const delivered = await runtime.parts.startupPrompts
    .deliverCustomCliStartupPrompt(handle, text, timeoutMs, expectedScript, signal)
    .catch(() => false)
  return delivered
    ? { promptDelivered: true }
    : {
        promptDelivered: false,
        warning:
          'The custom CLI agent did not become ready for its prompt or exited before it could be delivered. Send the prompt manually in the terminal.'
      }
}

async function readSshHostHome(
  connectionId: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<string | null> {
  const conn = getSshConnectionManager()?.getConnection(connectionId)
  if (!conn || timeoutMs <= 0) {
    return null
  }
  const host = await detectRemoteHostPlatform(conn, { signal }).catch(() => null)
  if (!host || signal?.aborted) {
    return null
  }
  const windows = isWindowsRemoteHost(host)
  const remoteHome = normalizeRemoteHome(
    await execCommand(conn, readRemoteHomeCommand(host), {
      wrapCommand: !windows,
      timeoutMs,
      ...(signal ? { signal } : {})
    }).catch(() => ''),
    host
  )
  return validateRemoteHome(remoteHome, host) ? remoteHome : null
}

export async function launchCustomCliAgentOnHost(
  runtime: OrcaRuntimeService,
  params: CustomCliAgentLaunchParams,
  options: {
    byAgent?: boolean
    movesHostWindow?: boolean
    callerNavigationId?: string | null
    signal?: AbortSignal
  } = {}
): Promise<RpcResultByMethod['customCliAgent.launch']> {
  const startedAtMs = Date.now()
  const wslUserAct = !options.byAgent
  const store = runtime.parts.host.requireStore()
  const settings = store.getSettings()
  const scope = await runtime.parts.catalog.resolveTerminalWorkspaceLaunchScope(
    params.worktree,
    undefined,
    {
      wslUserAct
    }
  )
  const resolved = resolveCustomCliAgentSelector(
    normalizeCustomCliAgents(settings.customCliAgents),
    params.agent
  )
  if (!resolved.ok) {
    if (!resolved.ambiguous) {
      const acpMatch = resolveCustomAcpAgentSelector(
        normalizeCustomAcpAgents(settings.customAcpAgents),
        params.agent
      )
      if (acpMatch.ok) {
        throw new InvalidArgumentError(
          `Custom ACP agent "${acpMatch.entry.name}" (${acpMatch.entry.id}) launches in Chat UI. Omit --surface or pass --surface chat.`
        )
      }
    }
    throw new InvalidArgumentError(resolved.error)
  }
  const entry = resolved.entry
  const { platform, shell, launchRuntime } = await resolveCustomCliLaunchShell(
    settings,
    store,
    scope
  )
  const plan = buildCustomCliStartupPlan(entry, {
    platform,
    shell,
    promptDelivery: 'auto-submit',
    ...(params.prompt !== undefined ? { prompt: params.prompt } : {})
  })
  const presentation =
    params.presentation === 'focused' && options.movesHostWindow === false
      ? ('background' as const)
      : params.presentation
  const terminal = await runtime.parts.launches.createTerminal(`id:${scope.id}`, {
    command: plan.launchCommand,
    ...(plan.env ? { env: plan.env } : {}),
    launchConfig: plan.launchConfig,
    title: entry.name,
    viewMode: 'terminal' as const,
    ...(launchRuntime ? { launchRuntime } : {}),
    ...(presentation ? { presentation, activate: presentation === 'focused' } : {}),
    ...(options.movesHostWindow === false ? { surfaceOwner: false as const } : {}),
    ...(wslUserAct ? { wslUserAct: true as const } : {}),
    ...(options.signal ? { signal: options.signal } : {})
  })

  let focusWarning: string | undefined
  if (params.presentation === 'focused' && options.movesHostWindow === false) {
    const pane = terminal.paneKey ? parsePaneKey(terminal.paneKey) : null
    const selected =
      options.callerNavigationId && pane
        ? await selectCreatedLaunchTabForCaller(
            runtime.parts.tabEdits,
            terminal.worktreeId,
            pane,
            options.callerNavigationId,
            { follow: true }
          )
        : false
    if (!selected) {
      focusWarning = customCliFocusWarning(terminal.handle)
    }
  }

  const hasPrompt = Boolean(params.prompt?.trim())
  let promptDelivered: boolean | undefined = hasPrompt ? true : undefined
  let warning: string | undefined
  if (plan.pasteDraftAfterLaunch !== null) {
    // Shell expands leading ~/ against the PTY's HOME (on the SSH host for SSH workspaces); match full expanded paths.
    const connectionId = scope.connectionId
    const promptScriptTarget = await resolveCustomCliPromptScriptTarget(
      {
        command: entry.command,
        commandArgs: entry.args,
        ...(plan.env?.HOME !== undefined ? { envHome: plan.env.HOME } : {}),
        isRemoteScope: Boolean(connectionId),
        localHome: homedir(),
        remainingBudgetMs: CUSTOM_CLI_HOST_LAUNCH_BUDGET_MS - (Date.now() - startedAtMs)
      },
      (budgetMs) =>
        connectionId
          ? readSshHostHome(connectionId, budgetMs, options.signal)
          : Promise.resolve(null)
    )
    const remainingBudgetMs = CUSTOM_CLI_HOST_LAUNCH_BUDGET_MS - (Date.now() - startedAtMs)
    if (!promptScriptTarget || remainingBudgetMs <= 0) {
      promptDelivered = false
      warning = !promptScriptTarget
        ? 'Could not resolve a script target for prompt readiness (bare shell, -c command string, or unresolved ~ home). Send the prompt manually or set an explicit script path.'
        : 'Custom CLI agent launch took too long to wait for prompt readiness. Send the prompt manually in the terminal.'
    } else {
      const delivered = await deliverCustomCliPromptAfterStart(
        runtime,
        terminal.handle,
        plan.pasteDraftAfterLaunch,
        Math.min(CUSTOM_CLI_PROMPT_READY_TIMEOUT_MS, remainingBudgetMs),
        promptScriptTarget,
        options.signal
      )
      promptDelivered = delivered.promptDelivered
      warning = delivered.warning
    }
  }

  const combinedWarning = mergeLaunchWarnings(focusWarning, warning)
  return {
    terminal: toPublicCustomCliTerminal(terminal),
    customAgentId: entry.id,
    customAgentName: entry.name,
    ...(promptDelivered !== undefined ? { promptDelivered } : {}),
    ...(combinedWarning ? { warning: combinedWarning } : {})
  }
}
