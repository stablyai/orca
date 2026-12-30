import { win32 as pathWin32 } from 'node:path'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { ORCA_HERMES_STARTUP_QUERY_ENV } from '../../../shared/agent-launch/startup/hermes-startup-query'
import {
  isHostCodexHomeForWsl,
  isWslCodexHomeForHost
} from '../../pty/shell-startup/codex-home-wsl-env'
import { addTerminalHandleToWslEnv, addWslEnvKeys } from '../../../shared/shell/wsl/wsl-env'
import {
  ORCA_KIRO_HOME_ENV,
  pinKiroHomeForShellStartup
} from '#shared/agent-launch/environment/kiro-home-shell-pin'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { isWindowsGitBashShellPath } from '../../pty/shell-startup/git-bash'
import type { LocalPtyLaunchPlan } from './local-pty-launch-plan'
import {
  ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV,
  resolveWindowsShellLaunchArgs
} from '../shell-launch/windows/shell-args'
import { windowsAttemptStartupCommand } from '../shell-launch/windows/shell-fallback-chain'
import type { PtySpawnOptions } from '../pty/provider-contract'

export function finalizeWindowsLocalPtySpawnEnvironment(args: {
  spawn: PtySpawnOptions
  plan: LocalPtyLaunchPlan
  env: Record<string, string>
}): void {
  const { spawn, plan, env } = args
  const codexHomeWslInfo = env.CODEX_HOME ? parseWslPath(env.CODEX_HOME) : null
  if (pathWin32.basename(plan.shellPath).toLowerCase() === 'wsl.exe') {
    // A Windows KIRO_HOME is not valid inside the guest.
    if (env.KIRO_HOME && !env.KIRO_HOME.startsWith('/')) {
      delete env.KIRO_HOME
    }
    pinKiroHomeForShellStartup(env, { isWsl: true })
    if (env[ORCA_KIRO_HOME_ENV]) {
      addWslEnvKeys(env, ['KIRO_HOME', ORCA_KIRO_HOME_ENV])
    }
    if (codexHomeWslInfo) {
      if (
        plan.launchWslDistro &&
        plan.launchWslDistro.toLowerCase() !== codexHomeWslInfo.distro.toLowerCase()
      ) {
        delete env.CODEX_HOME
        delete env.ORCA_CODEX_HOME
      } else {
        env.CODEX_HOME = codexHomeWslInfo.linuxPath
        env.ORCA_CODEX_HOME = codexHomeWslInfo.linuxPath
        // wsl.exe imports custom variables only through WSLENV.
        addWslEnvKeys(env, ['CODEX_HOME', 'ORCA_CODEX_HOME'])
        if (!plan.launchWslDistro) {
          const resolved = resolveWindowsShellLaunchArgs(
            plan.shellPath,
            plan.cwd,
            plan.defaultCwd,
            {
              distro: codexHomeWslInfo.distro
            }
          )
          plan.shellArgs = resolved.shellArgs
          plan.effectiveCwd = resolved.effectiveCwd
          plan.validationCwd = resolved.validationCwd
          plan.startupCommandDeliveredInShellArgs =
            resolved.startupCommandDeliveredInShellArgs === true
        }
      }
    } else if (isHostCodexHomeForWsl(env.CODEX_HOME)) {
      // Host-local CODEX_HOME cannot address WSL Codex; use the guest home.
      delete env.CODEX_HOME
      delete env.ORCA_CODEX_HOME
    } else if (env.CODEX_HOME) {
      addWslEnvKeys(env, ['CODEX_HOME', 'ORCA_CODEX_HOME'])
    }
    if (env.CLAUDE_CONFIG_DIR) {
      // Managed Claude needs the guest config imported through WSLENV.
      addWslEnvKeys(env, ['CLAUDE_CONFIG_DIR'])
    }
    if (env[CLAUDE_PROFILE_POINTER_ENV]) {
      addWslEnvKeys(env, [CLAUDE_PROFILE_POINTER_ENV, CLAUDE_INJECTED_CONFIG_DIR_ENV])
    }
    if (env[ORCA_HERMES_STARTUP_QUERY_ENV] !== undefined) {
      // Import the custom query variable so the WSL startup wrapper can consume it.
      addWslEnvKeys(env, [ORCA_HERMES_STARTUP_QUERY_ENV])
    }
    if (spawn.env?.KITTY_WINDOW_ID !== undefined && env.KITTY_WINDOW_ID !== undefined) {
      addWslEnvKeys(env, ['KITTY_WINDOW_ID/u'])
    }
  } else if (codexHomeWslInfo || isWslCodexHomeForHost(env.CODEX_HOME)) {
    // Windows cannot use guest Codex paths; clear the alias too or shell-ready would restore it.
    delete env.CODEX_HOME
    delete env.ORCA_CODEX_HOME
  }
  addTerminalHandleToWslEnv(env)

  const shellBasename = pathWin32.basename(plan.shellPath).toLowerCase()
  const codexLaunchPreflightCommand = env.ORCA_CODEX_LAUNCH_PREFLIGHT
  if (
    codexLaunchPreflightCommand &&
    (shellBasename === 'cmd.exe' || isWindowsGitBashShellPath(plan.shellPath))
  ) {
    if (shellBasename === 'cmd.exe') {
      // node-pty escapes argv quotes; expand the preflight quote inside cmd.exe instead.
      env[ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV] = '"'
    }
    const resolved = resolveWindowsShellLaunchArgs(
      plan.shellPath,
      plan.cwd,
      plan.defaultCwd,
      plan.launchWslContext,
      windowsAttemptStartupCommand(plan.windowsFallbackAttempts, plan.shellPath) ?? spawn.command,
      codexLaunchPreflightCommand
    )
    plan.shellArgs = resolved.shellArgs
    plan.effectiveCwd = resolved.effectiveCwd
    plan.validationCwd = resolved.validationCwd
    plan.startupCommandDeliveredInShellArgs = resolved.startupCommandDeliveredInShellArgs === true
  }
}
