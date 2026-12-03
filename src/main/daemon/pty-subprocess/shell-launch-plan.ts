import { win32 as pathWin32 } from 'node:path'
import {
  isWindowsGitBashShellPath,
  resolveWindowsGitBashShellPath
} from '../../pty/shell-startup/git-bash'
import {
  isHostCodexHomeForWsl,
  isWslCodexHomeForHost
} from '../../pty/shell-startup/codex-home-wsl-env'
import { addOrcaWslInteropEnv } from '../../pty/shell-startup/wsl-orca-env'
import { seedStartupPromptSuppressionEnv } from '../../pty/shell-startup/shell-startup-prompt-suppression-env'
import {
  resolveSafePtyDefaultCwd,
  assertSafeAgentStartupCwd
} from '../../providers/working-directory/default-cwd'
import { resolveWindowsPowerShellLaunch } from '../../providers/shell-launch/windows/powershell-executable'
import {
  buildWindowsPowerShellSpawnAttempts,
  type WindowsShellSpawnAttempt
} from '../../providers/shell-launch/windows/shell-fallback-chain'
import {
  ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV,
  resolveWindowsShellLaunchArgs
} from '../../providers/shell-launch/windows/shell-args'
import {
  resolveUnixShellPath,
  resolveUnixShellPathAsync
} from '../../providers/local-pty/local-pty-executable-spawn'
import { selectShellStartupFeatures } from '../../pty/shell-startup/shell-startup-features'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { addTerminalHandleToWslEnv, addWslEnvKeys } from '../../../shared/shell/wsl/wsl-env'
import {
  recognizeAgentProcessFromCommandLine,
  type RecognizedAgentProcess
} from '../../../shared/agent-status/process/agent-process-recognition'
import { ORCA_HERMES_STARTUP_QUERY_ENV } from '../../../shared/agent-launch/startup/hermes-startup-query'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { WINDOWS_GIT_BASH_SHELL } from '../../../shared/shell/launch/windows-terminal-shell'
import {
  getShellLaunchConfig,
  prepareShellLaunchAsync,
  resolvePtyShellPath,
  type PreparedShellLaunch
} from '../shell-readiness/shell-ready'
import { resolveWslSessionContext } from './wsl-session-context'
import { finalizeDaemonPtyEnvironment, rescrubDaemonPtyEnvironment } from './spawn-environment'
import type { PtySubprocessOptions } from './pty-subprocess'

export type PtyShellLaunchPlan = {
  shellPath: string
  shellArgs: string[]
  spawnCwd: string
  validationCwd: string
  startupCommandDeliveredInShellArgs: boolean
  windowsFallbackAttempts: WindowsShellSpawnAttempt[]
  startupAgentRecognition: RecognizedAgentProcess | null
}

type UnixShellLaunchRequest = Pick<
  PtySubprocessOptions,
  'shellOverride' | 'env' | 'command' | 'launchAgent' | 'terminalShellArgs'
>

function noteUnixShellFallback(
  env: Record<string, string>,
  preferredShellPath: string,
  shellPath: string
): void {
  env.SHELL = shellPath
  console.warn(
    `[daemon/pty] Preferred shell "${preferredShellPath}" is unavailable, fell back to "${shellPath}"`
  )
}

function resolveUnixShellLaunch(
  shellPath: string,
  env: Record<string, string | undefined>,
  opts: UnixShellLaunchRequest,
  prepared?: PreparedShellLaunch
): { args: string[]; env: Record<string, string> } {
  const waitsForShellReady = Boolean(opts.command)
  const userShellArgs = !opts.command && !opts.launchAgent ? opts.terminalShellArgs : undefined
  const shellLaunch = getShellLaunchConfig(
    shellPath,
    selectShellStartupFeatures({
      shellPath,
      env,
      hasStartupCommand: Boolean(opts.command),
      waitsForShellReady,
      emitsStartupIdentity: waitsForShellReady
    }),
    {
      hasStartupCommand: Boolean(opts.command),
      inheritedXdgDataDirs: env.XDG_DATA_DIRS,
      shellArgs: userShellArgs,
      prepared
    }
  )
  return { args: userShellArgs ?? shellLaunch.args ?? ['-l'], env: shellLaunch.env }
}

export type ClientUnixShellLaunch = {
  shellPath: string
  shellArgs: string[] | undefined
  env: Record<string, string>
}

/**
 * The Node daemon's Unix shell launch (resolved shell, login/wrapper args, wrapper env), computed
 * client-side for hosts that spawn `shellOverride` + `terminalShellArgs` verbatim
 * (orca-terminal-host). Their environment is inherited from this process plus the pane env.
 */
export async function createClientUnixShellLaunch(
  opts: UnixShellLaunchRequest
): Promise<ClientUnixShellLaunch> {
  const env = { ...opts.env }
  const preferredShellPath = opts.shellOverride || resolvePtyShellPath(env)
  const shellPath = await resolveUnixShellPathAsync(preferredShellPath)
  const fellBack = shellPath !== preferredShellPath
  if (fellBack) {
    noteUnixShellFallback(env, preferredShellPath, shellPath)
  }
  // Configured args target the missing shell; the fallback gets its own login/wrapper args.
  const request = fellBack ? { ...opts, terminalShellArgs: undefined } : opts
  if (request.command) {
    // The host runs startup commands with `-c` and has no ready barrier for wrapped shells.
    return { shellPath, shellArgs: request.terminalShellArgs, env }
  }
  const shellLaunch = resolveUnixShellLaunch(
    shellPath,
    { ...env, XDG_DATA_DIRS: env.XDG_DATA_DIRS ?? process.env.XDG_DATA_DIRS },
    request,
    await prepareShellLaunchAsync()
  )
  return { shellPath, shellArgs: shellLaunch.args, env: { ...env, ...shellLaunch.env } }
}

export function createPtyShellLaunchPlan(
  opts: PtySubprocessOptions,
  env: Record<string, string>
): PtyShellLaunchPlan {
  const resolvedWslContext = resolveWslSessionContext(opts)
  let shellPath = resolvedWslContext ? 'wsl.exe' : opts.shellOverride || resolvePtyShellPath(env)
  let shellArgs: string[]
  let startupCommandDeliveredInShellArgs = false
  let windowsFallbackAttempts: WindowsShellSpawnAttempt[] = []
  const startupAgentRecognition = recognizeAgentProcessFromCommandLine(opts.command)
  const requestedCwd = opts.cwd || resolveSafePtyDefaultCwd()
  if (opts.command && startupAgentRecognition) {
    assertSafeAgentStartupCwd(requestedCwd, opts.command)
  }
  let spawnCwd = requestedCwd
  let validationCwd = spawnCwd

  if (process.platform === 'win32') {
    const resolvedGitBashPath = resolveWindowsGitBashShellPath(shellPath)
    const shouldResolvePowerShellFamily =
      opts.terminalWindowsPowerShellImplementation !== undefined ||
      pathWin32.basename(shellPath) === shellPath
    if (resolvedGitBashPath) {
      shellPath = resolvedGitBashPath
    } else if (shellPath.trim() === WINDOWS_GIT_BASH_SHELL) {
      shellPath = 'powershell.exe'
    } else {
      shellPath = shouldResolvePowerShellFamily
        ? (resolveWindowsPowerShellLaunch(shellPath, opts.terminalWindowsPowerShellImplementation, {
            env
          }) ?? shellPath)
        : shellPath
    }
    if (
      pathWin32.basename(shellPath).toLowerCase() === 'cmd.exe' &&
      env.ORCA_CODEX_LAUNCH_PREFLIGHT
    ) {
      env[ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV] = '"'
    }
    windowsFallbackAttempts = buildWindowsPowerShellSpawnAttempts({
      shellPath,
      cwd: spawnCwd,
      defaultCwd: resolveSafePtyDefaultCwd(),
      wslContext: resolvedWslContext,
      startupCommand: opts.command,
      resolveOptions: { env }
    })
    const primaryAttempt = windowsFallbackAttempts[0]
    if (primaryAttempt) {
      shellPath = primaryAttempt.shellPath
      shellArgs = primaryAttempt.shellArgs
      spawnCwd = primaryAttempt.effectiveCwd
      validationCwd = primaryAttempt.validationCwd
      startupCommandDeliveredInShellArgs = primaryAttempt.startupCommandDeliveredInShellArgs
    } else {
      const resolved = resolveWindowsShellLaunchArgs(
        shellPath,
        spawnCwd,
        resolveSafePtyDefaultCwd(),
        resolvedWslContext,
        opts.command,
        env.ORCA_CODEX_LAUNCH_PREFLIGHT
      )
      shellArgs = resolved.shellArgs
      spawnCwd = resolved.effectiveCwd
      validationCwd = resolved.validationCwd
      startupCommandDeliveredInShellArgs = resolved.startupCommandDeliveredInShellArgs === true
    }
    if (isWindowsGitBashShellPath(shellPath)) {
      env.CHERE_INVOKING ??= '1'
    }
    const codexHomeWslInfo = env.CODEX_HOME ? parseWslPath(env.CODEX_HOME) : null
    if (pathWin32.basename(shellPath).toLowerCase() === 'wsl.exe') {
      if (codexHomeWslInfo) {
        const launchWslDistro = resolvedWslContext?.distro
        if (launchWslDistro && launchWslDistro !== codexHomeWslInfo.distro) {
          delete env.CODEX_HOME
          delete env.ORCA_CODEX_HOME
        } else {
          env.CODEX_HOME = codexHomeWslInfo.linuxPath
          env.ORCA_CODEX_HOME = codexHomeWslInfo.linuxPath
          addWslEnvKeys(env, ['CODEX_HOME', 'ORCA_CODEX_HOME'])
          if (!launchWslDistro) {
            const resolved = resolveWindowsShellLaunchArgs(
              shellPath,
              requestedCwd,
              resolveSafePtyDefaultCwd(),
              { distro: codexHomeWslInfo.distro },
              opts.command,
              env.ORCA_CODEX_LAUNCH_PREFLIGHT
            )
            shellArgs = resolved.shellArgs
            spawnCwd = resolved.effectiveCwd
            validationCwd = resolved.validationCwd
            startupCommandDeliveredInShellArgs =
              resolved.startupCommandDeliveredInShellArgs === true
          }
        }
      } else if (isHostCodexHomeForWsl(env.CODEX_HOME)) {
        delete env.CODEX_HOME
        delete env.ORCA_CODEX_HOME
      } else if (env.CODEX_HOME) {
        addWslEnvKeys(env, ['CODEX_HOME', 'ORCA_CODEX_HOME'])
      }
      if (env.CLAUDE_CONFIG_DIR) {
        addWslEnvKeys(env, ['CLAUDE_CONFIG_DIR'])
      }
      if (env[CLAUDE_PROFILE_POINTER_ENV]) {
        addWslEnvKeys(env, [CLAUDE_PROFILE_POINTER_ENV, CLAUDE_INJECTED_CONFIG_DIR_ENV])
      }
      if (env[ORCA_HERMES_STARTUP_QUERY_ENV] !== undefined) {
        addWslEnvKeys(env, [ORCA_HERMES_STARTUP_QUERY_ENV])
      }
      if (opts.env?.KITTY_WINDOW_ID !== undefined && env.KITTY_WINDOW_ID !== undefined) {
        addWslEnvKeys(env, ['KITTY_WINDOW_ID/u'])
      }
    } else if (codexHomeWslInfo || isWslCodexHomeForHost(env.CODEX_HOME)) {
      delete env.CODEX_HOME
      delete env.ORCA_CODEX_HOME
    }
    if (pathWin32.basename(shellPath).toLowerCase() === 'wsl.exe') {
      addOrcaWslInteropEnv(env)
    }
    addTerminalHandleToWslEnv(env)
  } else {
    rescrubDaemonPtyEnvironment(env, opts)
    const preferredShellPath = shellPath
    shellPath = resolveUnixShellPath(shellPath)
    if (shellPath !== preferredShellPath) {
      noteUnixShellFallback(env, preferredShellPath, shellPath)
    }
    delete env.ORCA_SHELL_FEATURES
    const shellLaunch = resolveUnixShellLaunch(shellPath, env, opts)
    Object.assign(env, shellLaunch.env)
    shellArgs = shellLaunch.args
  }

  seedStartupPromptSuppressionEnv(env, {
    hasStartupCommand: Boolean(opts.command),
    shellPath,
    envToDelete: opts.envToDelete
  })
  finalizeDaemonPtyEnvironment(env, opts.env, opts.envToDelete)

  return {
    shellPath,
    shellArgs,
    spawnCwd,
    validationCwd,
    startupCommandDeliveredInShellArgs,
    windowsFallbackAttempts,
    startupAgentRecognition
  }
}
