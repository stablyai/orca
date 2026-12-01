import {
  claudeTerminalAccountContext,
  type TerminalAccountContext,
  type TerminalLaunch
} from './claude-terminal-account-context'
import {
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV,
  resolveSetupAgentSequenceLaunchCommand
} from '../../../shared/agent-launch/startup/setup-agent-sequencing'
import { resolveStartupShell } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveWindowsShellStartupFamily } from '../../../shared/shell/launch/windows-terminal-shell'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import {
  CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV,
  CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV
} from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { delimiter, posix, resolve } from 'node:path'
import { access } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { withClaudeAgentViewPlugin } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view-launch'
import {
  claudeBackgroundArgs,
  runClaudeBackgroundAttempts
} from '../../../shared/text-generation/launch/claude-background-run-isolation'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { blockedWslDistroForExec } from '../../wsl/discovery/wsl-background-exec-gate'
import { getHostShutdownSignal, isHostShuttingDown } from '../../startup/quit/host-shutdown-state'
import { claudeCliFlagSupport } from '../cli-capabilities/claude-cli-flag-support'
import { normalizedClaudeAccountFolder } from '../cli-capabilities/claude-account-refusals'
import { markClaudePluginRefusedPane } from './claude-plugin-refused-panes'
import {
  localPreparationBucketForPath,
  resolveLocalProbeCommand,
  runBoundedPreparationCheck,
  runWslSideloadProbe,
  wslGuestFolderExists
} from './claude-wsl-probe-runner'

// A cold CLI loads settings and managed policy before answering; launches never wait on this.
const TIMEOUT_MS = 15_000
// Avoid repeating PATH discovery on every launch when Claude is not installed; still recovers soon after install.
const MISSING_CLI_RETRY_MS = 30_000

// Bumped when subagent navigation is turned off or on, so launch checks still queued from before don't start.
let navigationGeneration = 0

export function invalidateQueuedClaudeTerminalSideloadChecks(): void {
  navigationGeneration++
  claudeCliFlagSupport.pruneSideloadProbes?.()
}

type PrewarmClaudeTerminalSideloadDeps = {
  support: typeof claudeCliFlagSupport
  runProcess: typeof runProcess
  runWslProbe: typeof runWslSideloadProbe
  resolveCommandOnLocalPath: typeof resolveLocalProbeCommand
  folderExists?: (path: string) => Promise<boolean>
  wslFolderExists?: (distro: string | undefined, linuxPath: string) => Promise<boolean>
  blockedWslDistro?: typeof blockedWslDistroForExec
}

const DEFAULT_PREWARM_DEPS: PrewarmClaudeTerminalSideloadDeps = {
  support: claudeCliFlagSupport,
  runProcess,
  runWslProbe: runWslSideloadProbe,
  resolveCommandOnLocalPath: resolveLocalProbeCommand,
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
  const checkFolder = async (signal?: AbortSignal): Promise<boolean> => {
    if (!launch.explicitConfigDir || !launch.accountConfigDir) {
      return true
    }
    const target = input.wsl ? resolvedGuestConfigDir : resolve(launch.cwd, launch.accountConfigDir)
    const fn = input.wsl
      ? deps.wslFolderExists && target
        ? () => deps.wslFolderExists!(distro, target)
        : null
      : deps.folderExists && target
        ? () => deps.folderExists!(target)
        : null
    if (!fn) {
      return true
    }
    const bucket = input.wsl
      ? (launch.hostKey ?? `wsl:${distro ?? 'default'}`)
      : localPreparationBucketForPath(target!)
    const outcome = await runBoundedPreparationCheck(
      deps.support,
      input.wsl ? 'wsl' : 'local',
      bucket,
      fn,
      signal
    )
    return outcome.kind === 'ok' && outcome.value
  }
  const blockedWslDistro = deps.blockedWslDistro ?? blockedWslDistroForExec
  const skipped = { code: null, stdout: '', stderr: '', skipped: true }
  await deps.support.probeSideload?.(
    launch,
    async (start, probeSignal) => {
      const signal = AbortSignal.any([getHostShutdownSignal(), probeSignal])
      const activeCurrent = (): boolean => !signal.aborted && isCurrent()
      if (
        !activeCurrent() ||
        (input.wsl && ((await blockedWslDistro(distro)) || !activeCurrent())) ||
        !(await checkFolder(signal)) ||
        !activeCurrent()
      ) {
        return skipped
      }
      let command: string | null = launch.command
      if (!input.wsl) {
        const pathBucket = `local-path:${launch.command}\0${launch.cwd}\0${launch.env.PATH ?? launch.env.Path ?? ''}\0${launch.env.HOME ?? launch.env.USERPROFILE ?? ''}`
        const resolved = await runBoundedPreparationCheck(
          deps.support,
          'local',
          pathBucket,
          () =>
            deps.resolveCommandOnLocalPath(launch.command, { cwd: launch.cwd, env: launch.env }),
          signal
        )
        if (resolved.kind === 'aborted' || !activeCurrent()) {
          return skipped
        }
        command = resolved.value
      }
      if (!command) {
        return { code: null, stdout: '', stderr: '', retryAfterMs: MISSING_CLI_RETRY_MS }
      }
      return runClaudeBackgroundAttempts({
        agentId: 'claude',
        run: async (strictMcp) => {
          if (
            !activeCurrent() ||
            (input.wsl && (await blockedWslDistro(distro))) ||
            !(await checkFolder(signal)) ||
            !activeCurrent() ||
            !start()
          ) {
            return skipped
          }
          const shared = {
            cwd: launch.cwd,
            program: command,
            args: ['--plugin-dir', root, '--print', ...claudeBackgroundArgs(strictMcp)],
            env: launch.env,
            timeoutMs: TIMEOUT_MS,
            maxOutputBytes: 8192,
            signal
          }
          return input.wsl
            ? deps.runWslProbe({ ...shared, distro, configDirToCheck: resolvedGuestConfigDir })
            : deps.runProcess({ ...shared, input: '', terminationBarrier: true })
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
  delete env[CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV]
}

export function prepareClaudeTerminalSideload(
  input: TerminalLaunch,
  support = claudeCliFlagSupport,
  precomputedLaunch?: TerminalAccountContext | null
): void {
  const root = input.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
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
  const distro = (input.cwd ? parseWslUncPath(input.cwd)?.distro : undefined) ?? input.wsl?.distro
  const hostKey = launch?.hostKey ?? (input.wsl ? `wsl:${distro ?? 'default'}` : undefined)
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
  if (input.env.CLAUDE_CODE_PLUGIN_DIRS !== undefined) {
    input.env.CLAUDE_CODE_PLUGIN_DIRS = input.env.CLAUDE_CODE_PLUGIN_DIRS.split(sep)
      .filter((path) => path !== root && path !== hookPlugin)
      .join(sep)
  }
  if (root) {
    input.env[CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV] = root
  }
  if (hookPlugin) {
    input.env[CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV] = hookPlugin
  }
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
