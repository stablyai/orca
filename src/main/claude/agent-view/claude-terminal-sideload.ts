import {
  claudeTerminalAccountContext,
  type TerminalLaunch
} from './claude-terminal-account-context'
import {
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV,
  resolveSetupAgentSequenceLaunchCommand
} from '../../../shared/agent-launch/startup/setup-agent-sequencing'
import { resolveExecutableCommandAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { resolveStartupShell } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveWindowsShellStartupFamily } from '../../../shared/shell/launch/windows-terminal-shell'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { delimiter, isAbsolute, resolve } from 'node:path'
import { access } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { withClaudeAgentViewPlugin } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view-launch'
import {
  claudeBackgroundArgs,
  runClaudeBackgroundAttempts
} from '../../../shared/text-generation/launch/claude-background-run-isolation'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { blockedWslDistroForExec } from '../../wsl/discovery/wsl-background-exec-gate'
import { isHostShuttingDown } from '../../startup/quit/host-shutdown-state'
import {
  claudeCliFlagSupport,
  type ClaudeCliLaunch
} from '../cli-capabilities/claude-cli-flag-support'
import { markClaudePluginRefusedPane } from './claude-plugin-refused-panes'

// A cold CLI loads settings and managed policy before answering; launches never wait on this.
const TIMEOUT_MS = 15_000
// Avoid repeating PATH discovery on every launch when Claude is not installed; still recovers soon after install.
const MISSING_CLI_RETRY_MS = 30_000

// Bumped when subagent navigation is turned off or on, so launch checks still queued from before don't start.
let navigationGeneration = 0

export function invalidateQueuedClaudeTerminalSideloadChecks(): void {
  navigationGeneration++
}

async function resolveProbeCommand(
  command: string,
  options: { cwd: string; env: Record<string, string> }
): Promise<string | null> {
  return resolveExecutableCommandAsync(
    /[\\/]/.test(command) && !isAbsolute(command) && !command.startsWith('~')
      ? resolve(options.cwd, command)
      : command,
    {
      pathEnv: options.env.PATH ?? options.env.Path,
      homePath: options.env.HOME ?? options.env.USERPROFILE
    }
  )
}

type PrewarmClaudeTerminalSideloadDeps = {
  support: typeof claudeCliFlagSupport
  runProcess: typeof runProcess
  runWslProcess: typeof runWslProcess
  resolveCommandOnLocalPath: typeof resolveProbeCommand
  folderExists?: (path: string) => Promise<boolean>
}

const DEFAULT_PREWARM_DEPS: PrewarmClaudeTerminalSideloadDeps = {
  support: claudeCliFlagSupport,
  runProcess,
  runWslProcess,
  resolveCommandOnLocalPath: resolveProbeCommand,
  folderExists: (path: string): Promise<boolean> =>
    access(path).then(
      () => true,
      () => false
    )
}

/** Only the background hook preparation runs this probe; terminal delivery never waits on it. */
export async function prewarmClaudeTerminalSideload(
  // `isCurrent` turns false once navigation is turned off, so a queued check never starts after that.
  input: TerminalLaunch & { isCurrent?: () => boolean; precomputedLaunch?: ClaudeCliLaunch | null },
  deps: PrewarmClaudeTerminalSideloadDeps = DEFAULT_PREWARM_DEPS
): Promise<void> {
  const root = input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR || input.env[CLAUDE_HOOK_PLUGIN_DIR_ENV]
  const isCurrent = (): boolean => !isHostShuttingDown() && input.isCurrent?.() !== false
  // A setup-gated launcher must not run any `claude` binary before its setup succeeds.
  if (!root || !isCurrent() || input.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]) {
    return
  }
  const launch =
    input.precomputedLaunch !== undefined
      ? input.precomputedLaunch
      : claudeTerminalAccountContext(input)
  // A plain shell probes only to learn whether a remembered refusal has lifted.
  if (
    !launch ||
    (!resolveSetupAgentSequenceLaunchCommand(input.env, input.command) &&
      !deps.support.sideloadRefused?.(launch))
  ) {
    return
  }
  const configFolderExists = async (): Promise<boolean> => {
    if (
      input.wsl ||
      !launch.env.CLAUDE_CONFIG_DIR ||
      !launch.accountConfigDir ||
      !deps.folderExists
    ) {
      return true
    }
    return deps.folderExists(resolve(launch.cwd, launch.accountConfigDir))
  }
  await deps.support.probeSideload?.(
    launch,
    async (start) => {
      // A removed profile's folder is gone, and Claude would recreate it.
      if (!isCurrent() || !(await configFolderExists()) || !isCurrent()) {
        return { code: null, stdout: '', stderr: '', skipped: true }
      }
      const distro =
        (input.cwd ? parseWslUncPath(input.cwd)?.distro : undefined) ?? input.wsl?.distro
      if (input.wsl && ((await blockedWslDistroForExec(distro)) || !isCurrent())) {
        return { code: null, stdout: '', stderr: '', skipped: true }
      }
      const command = input.wsl
        ? launch.command
        : await deps.resolveCommandOnLocalPath(launch.command, { cwd: launch.cwd, env: launch.env })
      if (!isCurrent()) {
        return { code: null, stdout: '', stderr: '', skipped: true }
      }
      if (!command) {
        return { code: null, stdout: '', stderr: '', retryAfterMs: MISSING_CLI_RETRY_MS }
      }
      return runClaudeBackgroundAttempts({
        agentId: 'claude',
        run: async (strictMcp) => {
          if (!isCurrent() || !(await configFolderExists()) || !isCurrent() || !start()) {
            return { code: null, stdout: '', stderr: '', skipped: true }
          }
          const args = ['--plugin-dir', root, '--print', ...claudeBackgroundArgs(strictMcp)]
          return input.wsl
            ? deps.runWslProcess({
                distro,
                loginPath: 'preferred',
                cwd: launch.cwd,
                program: command,
                args,
                env: launch.env,
                input: '',
                timeoutMs: TIMEOUT_MS,
                maxOutputBytes: 8192
              })
            : deps.runProcess({
                program: command,
                args,
                cwd: launch.cwd,
                env: launch.env,
                input: '',
                timeoutMs: TIMEOUT_MS,
                maxOutputBytes: 8192,
                terminationBarrier: true
              })
        },
        failedExit: (result) => ({
          exitCode: result.code,
          stdout: result.stdout,
          stderr: result.stderr
        })
      })
    },
    isCurrent
  )
}

export function prepareClaudeTerminalSideload(
  input: TerminalLaunch,
  support = claudeCliFlagSupport,
  precomputedLaunch?: ClaudeCliLaunch | null
): void {
  const root = input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
  const hookPlugin = input.env[CLAUDE_HOOK_PLUGIN_DIR_ENV]
  if (!root && !hookPlugin) {
    return
  }
  const launch =
    precomputedLaunch !== undefined ? precomputedLaunch : claudeTerminalAccountContext(input, false)
  const refused = launch !== null && support.sideloadRefused?.(launch) === true
  if (root) {
    markClaudePluginRefusedPane(input.env.ORCA_PANE_KEY, refused)
  }
  if (!refused) {
    return
  }
  const paths = input.env.CLAUDE_CODE_PLUGIN_DIRS
  if (paths !== undefined) {
    input.env.CLAUDE_CODE_PLUGIN_DIRS = paths
      .split(input.wsl ? ':' : delimiter)
      .filter((path) => (!root || path !== root) && (!hookPlugin || path !== hookPlugin))
      .join(input.wsl ? ':' : delimiter)
  }
  delete input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
  delete input.env.ORCA_CLAUDE_CONFIG_DIR
  // The shell function would otherwise re-add Orca's status-hook plugin for unhooked folders.
  delete input.env[CLAUDE_HOOK_PLUGIN_DIR_ENV]
}

export function prepareClaudeTerminalLaunch(input: TerminalLaunch): string | undefined {
  if (!input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR || !input.command) {
    return input.command
  }
  prepareClaudeTerminalSideload(input)
  const root = input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
  if (!root) {
    return input.command
  }
  return withClaudeAgentViewPlugin(input.command, root, input.shell)
}

export function prepareClaudeTerminalHooks(
  baseEnv: Record<string, string>,
  opts: {
    inheritedClaudeAccountEnv?: TerminalLaunch['inheritedAccountEnv']
    envToDelete?: readonly string[]
    launchCommand?: string
    cwd?: string
    isWsl?: boolean
    shellPath?: string
    wslDistro?: string | null
  }
): void {
  if (!baseEnv.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR && !baseEnv[CLAUDE_HOOK_PLUGIN_DIR_ENV]) {
    return
  }
  const claudeLaunch = {
    env: baseEnv,
    inheritedAccountEnv: opts.inheritedClaudeAccountEnv,
    envToDelete: opts.envToDelete,
    command: opts.launchCommand,
    cwd: opts.cwd,
    shell: resolveStartupShell(
      opts.isWsl ? 'linux' : process.platform,
      process.platform === 'win32' ? resolveWindowsShellStartupFamily(opts.shellPath) : undefined
    ),
    ...(opts.isWsl ? { wsl: { distro: opts.wslDistro ?? undefined } } : {})
  }
  const launch = claudeTerminalAccountContext(claudeLaunch, false)
  const directClaude =
    Boolean(opts.launchCommand) &&
    withClaudeAgentViewPlugin(opts.launchCommand!, 'orca-probe', claudeLaunch.shell) !==
      opts.launchCommand
  const needsPrewarm =
    !isHostShuttingDown() &&
    !baseEnv[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] &&
    launch !== null &&
    (directClaude || claudeCliFlagSupport.sideloadRefused?.(launch) === true) &&
    !claudeCliFlagSupport.sideloadProbeFresh?.(launch)
  if (needsPrewarm) {
    const generation = navigationGeneration
    const probeEnv = { ...baseEnv }
    void prewarmClaudeTerminalSideload({
      ...claudeLaunch,
      env: probeEnv,
      precomputedLaunch: { ...launch, env: { ...launch.env } },
      isCurrent: () => generation === navigationGeneration
    }).catch(() => {})
  }
  prepareClaudeTerminalSideload(claudeLaunch, claudeCliFlagSupport, launch)
}
