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
import { claudeCliFlagSupport } from '../cli-capabilities/claude-cli-flag-support'
import { markClaudePluginRefusedPane } from './claude-plugin-refused-panes'

// A cold CLI loads settings and managed policy before answering; launches never wait on this.
const TIMEOUT_MS = 15_000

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

/** Only the background hook preparation runs this probe; terminal delivery never waits on it. */
export async function prewarmClaudeTerminalSideload(
  // `isCurrent` turns false once navigation is turned off, so a queued check never starts after that.
  input: TerminalLaunch & { isCurrent?: () => boolean },
  deps = {
    support: claudeCliFlagSupport,
    runProcess,
    runWslProcess,
    resolveCommandOnLocalPath: resolveProbeCommand,
    folderExists: (path: string): Promise<boolean> =>
      access(path).then(
        () => true,
        () => false
      )
  } as {
    support: typeof claudeCliFlagSupport
    runProcess: typeof runProcess
    runWslProcess: typeof runWslProcess
    resolveCommandOnLocalPath: typeof resolveProbeCommand
    folderExists?: (path: string) => Promise<boolean>
  }
): Promise<void> {
  const root = input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
  if (!root) {
    return
  }
  const launch = claudeTerminalAccountContext(input)
  // A setup-gated launcher must not run before its setup succeeds; only a PATH `claude` is probed.
  const sequenced = Boolean(input.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV])
  // Its own `PATH=` can point bare `claude` at a project wrapper.
  const sequencedPath =
    sequenced && /(^|\s)PATH=/.test(input.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] ?? '')
  // A plain shell probes only to learn whether a remembered refusal has lifted.
  if (
    !launch ||
    (sequenced && /[\\/]/.test(launch.command)) ||
    sequencedPath ||
    (!resolveSetupAgentSequenceLaunchCommand(input.env, input.command) &&
      !deps.support.sideloadRefused?.(launch))
  ) {
    return
  }
  await deps.support.probeSideload?.(launch, async (start) => {
    // A removed profile's folder is gone, and Claude would recreate it.
    if (
      input.isCurrent?.() === false ||
      (!input.wsl &&
        launch.env.CLAUDE_CONFIG_DIR &&
        launch.accountConfigDir &&
        deps.folderExists &&
        !(await deps.folderExists(resolve(launch.cwd, launch.accountConfigDir))))
    ) {
      return { code: null, stdout: '', stderr: '', skipped: true }
    }
    const distro = (input.cwd ? parseWslUncPath(input.cwd)?.distro : undefined) ?? input.wsl?.distro
    if (input.wsl && (await blockedWslDistroForExec(distro))) {
      return { code: null, stdout: '', stderr: '', skipped: true }
    }
    const command = input.wsl
      ? launch.command
      : await deps.resolveCommandOnLocalPath(launch.command, { cwd: launch.cwd, env: launch.env })
    if (!command) {
      return { code: null, stdout: '', stderr: '', skipped: true }
    }
    return runClaudeBackgroundAttempts({
      agentId: 'claude',
      run: async (strictMcp) => {
        if (input.isCurrent?.() === false || !start()) {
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
  })
}

export function prepareClaudeTerminalSideload(
  input: TerminalLaunch,
  support = claudeCliFlagSupport
): void {
  const root = input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
  if (!root) {
    return
  }
  const launch = claudeTerminalAccountContext(input, false)
  const refused = launch !== null && support.sideloadRefused?.(launch) === true
  markClaudePluginRefusedPane(input.env.ORCA_PANE_KEY, refused)
  if (!refused) {
    return
  }
  const paths = input.env.CLAUDE_CODE_PLUGIN_DIRS
  if (paths !== undefined) {
    input.env.CLAUDE_CODE_PLUGIN_DIRS = paths
      .split(input.wsl ? ':' : delimiter)
      .filter((path) => path !== root)
      .join(input.wsl ? ':' : delimiter)
  }
  delete input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
  delete input.env.ORCA_CLAUDE_CONFIG_DIR
}

export function prepareClaudeTerminalLaunch(input: TerminalLaunch): string | undefined {
  prepareClaudeTerminalSideload(input)
  const root = input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
  if (!root || !input.command) {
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
  const generation = navigationGeneration
  void prewarmClaudeTerminalSideload({
    ...claudeLaunch,
    env: { ...baseEnv },
    isCurrent: () => generation === navigationGeneration
  }).catch(() => {})
  prepareClaudeTerminalSideload(claudeLaunch)
}
