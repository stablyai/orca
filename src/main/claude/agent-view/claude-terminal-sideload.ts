import {
  claudeTerminalAccountContext,
  type TerminalAccountContext,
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
import {
  CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV,
  CLAUDE_DEFERRED_CONFIG_DIR_ENV,
  CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV
} from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { delimiter, isAbsolute, posix, resolve } from 'node:path'
import { access } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { withClaudeAgentViewPlugin } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view-launch'
import {
  claudeBackgroundArgs,
  runClaudeBackgroundAttempts
} from '../../../shared/text-generation/launch/claude-background-run-isolation'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { blockedWslDistroForExec } from '../../wsl/discovery/wsl-background-exec-gate'
import { isHostShuttingDown } from '../../startup/quit/host-shutdown-state'
import { claudeCliFlagSupport } from '../cli-capabilities/claude-cli-flag-support'
import { normalizedClaudeAccountFolder } from '../cli-capabilities/claude-account-refusals'
import { markClaudePluginRefusedPane } from './claude-plugin-refused-panes'
import { runWslSideloadProbe, wslGuestFolderExists } from './claude-wsl-probe-runner'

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
  const target =
    /[\\/]/.test(command) && !isAbsolute(command) && !command.startsWith('~')
      ? resolve(options.cwd, command)
      : command
  return resolveExecutableCommandAsync(target, {
    pathEnv: options.env.PATH ?? options.env.Path,
    homePath: options.env.HOME ?? options.env.USERPROFILE
  })
}

type PrewarmClaudeTerminalSideloadDeps = {
  support: typeof claudeCliFlagSupport
  runProcess: typeof runProcess
  runWslProbe: typeof runWslSideloadProbe
  resolveCommandOnLocalPath: typeof resolveProbeCommand
  folderExists?: (path: string) => Promise<boolean>
  wslFolderExists?: (distro: string | undefined, linuxPath: string) => Promise<boolean>
  blockedWslDistro?: typeof blockedWslDistroForExec
}

const DEFAULT_PREWARM_DEPS: PrewarmClaudeTerminalSideloadDeps = {
  support: claudeCliFlagSupport,
  runProcess,
  runWslProbe: runWslSideloadProbe,
  resolveCommandOnLocalPath: resolveProbeCommand,
  folderExists: (path) =>
    access(path).then(
      () => true,
      () => false
    ),
  wslFolderExists: wslGuestFolderExists,
  blockedWslDistro: blockedWslDistroForExec
}

/** Only the background hook preparation runs this probe; terminal delivery never waits on it. */
export async function prewarmClaudeTerminalSideload(
  // `isCurrent` turns false once navigation is turned off, so a queued check never starts after that.
  input: TerminalLaunch & {
    isCurrent?: () => boolean
    precomputedLaunch?: TerminalAccountContext | null
  },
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
  const distro = (input.cwd ? parseWslUncPath(input.cwd)?.distro : undefined) ?? input.wsl?.distro
  const resolvedGuestConfigDir =
    input.wsl && launch.explicitConfigDir && launch.accountConfigDir
      ? posix.resolve(launch.cwd, launch.accountConfigDir)
      : undefined
  const configFolderExists = async (): Promise<boolean> => {
    if (!launch.explicitConfigDir || !launch.accountConfigDir) {
      return true
    }
    if (input.wsl) {
      return deps.wslFolderExists && resolvedGuestConfigDir
        ? deps.wslFolderExists(distro, resolvedGuestConfigDir)
        : true
    }
    return deps.folderExists
      ? deps.folderExists(resolve(launch.cwd, launch.accountConfigDir))
      : true
  }
  const blockedWslDistro = deps.blockedWslDistro ?? blockedWslDistroForExec
  const skipped = { code: null, stdout: '', stderr: '', skipped: true }
  await deps.support.probeSideload?.(
    launch,
    async (start) => {
      if (!isCurrent()) {
        return skipped
      }
      // Verify the WSL distro is running before touching its 9P share or spawning wsl.exe.
      if (input.wsl && ((await blockedWslDistro(distro)) || !isCurrent())) {
        return skipped
      }
      // A removed profile's folder is gone, and Claude would recreate it.
      if (!(await configFolderExists()) || !isCurrent()) {
        return skipped
      }
      const command = input.wsl
        ? launch.command
        : await deps.resolveCommandOnLocalPath(launch.command, { cwd: launch.cwd, env: launch.env })
      if (!isCurrent()) {
        return skipped
      }
      if (!command) {
        return { code: null, stdout: '', stderr: '', retryAfterMs: MISSING_CLI_RETRY_MS }
      }
      return runClaudeBackgroundAttempts({
        agentId: 'claude',
        run: async (strictMcp) => {
          if (
            !isCurrent() ||
            (input.wsl && (await blockedWslDistro(distro))) ||
            !(await configFolderExists()) ||
            !isCurrent() ||
            !start()
          ) {
            return skipped
          }
          const args = ['--plugin-dir', root, '--print', ...claudeBackgroundArgs(strictMcp)]
          return input.wsl
            ? deps.runWslProbe({
                distro,
                cwd: launch.cwd,
                program: command,
                args,
                env: launch.env,
                timeoutMs: TIMEOUT_MS,
                maxOutputBytes: 8192,
                configDirToCheck: resolvedGuestConfigDir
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

function clearDeferredSideloadEnv(env: Record<string, string>): void {
  delete env[CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV]
  delete env[CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV]
  delete env[CLAUDE_DEFERRED_CONFIG_DIR_ENV]
  delete env[CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV]
}

export function prepareClaudeTerminalSideload(
  input: TerminalLaunch,
  support = claudeCliFlagSupport,
  precomputedLaunch?: TerminalAccountContext | null
): void {
  const root = input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
  const configDir = input.env.ORCA_CLAUDE_CONFIG_DIR
  const hookPlugin = input.env[CLAUDE_HOOK_PLUGIN_DIR_ENV]
  clearDeferredSideloadEnv(input.env)
  if (!root && !hookPlugin) {
    return
  }
  const launch =
    precomputedLaunch !== undefined ? precomputedLaunch : claudeTerminalAccountContext(input, false)
  const refused = launch !== null && support.sideloadRefused?.(launch) === true
  if (root) {
    markClaudePluginRefusedPane(input.env.ORCA_PANE_KEY, refused)
  }
  const sep = input.wsl ? ':' : delimiter
  const hostKey =
    launch?.hostKey ??
    (input.wsl
      ? `wsl:${(input.cwd ? parseWslUncPath(input.cwd)?.distro : undefined) ?? input.wsl.distro ?? 'default'}`
      : undefined)
  const refusedFolders = new Set(support.sideloadRefusedFolders?.(hostKey) ?? [])
  if (refused && launch) {
    refusedFolders.add(normalizedClaudeAccountFolder(launch))
  }
  if (refusedFolders.size > 0) {
    input.env[CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV] = [...refusedFolders].join(sep)
  }
  if (!refused) {
    return
  }
  const paths = input.env.CLAUDE_CODE_PLUGIN_DIRS
  if (paths !== undefined) {
    input.env.CLAUDE_CODE_PLUGIN_DIRS = paths
      .split(sep)
      .filter((path) => (!root || path !== root) && (!hookPlugin || path !== hookPlugin))
      .join(sep)
  }
  // Preserve eligible Orca plugin paths for the shell function so switching to an allowed account restores them.
  Object.assign(input.env, {
    ...(root ? { [CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV]: root } : {}),
    ...(configDir ? { [CLAUDE_DEFERRED_CONFIG_DIR_ENV]: configDir } : {}),
    ...(hookPlugin ? { [CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV]: hookPlugin } : {})
  })
  delete input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
  delete input.env.ORCA_CLAUDE_CONFIG_DIR
  delete input.env[CLAUDE_HOOK_PLUGIN_DIR_ENV]
}

export function prepareClaudeTerminalLaunch(input: TerminalLaunch): string | undefined {
  if (!input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR || !input.command) {
    return input.command
  }
  prepareClaudeTerminalSideload(input)
  const root = input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
  return root ? withClaudeAgentViewPlugin(input.command, root, input.shell) : input.command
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
    clearDeferredSideloadEnv(baseEnv)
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
