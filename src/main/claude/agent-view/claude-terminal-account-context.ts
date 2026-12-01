import { homedir } from 'node:os'
import { join, posix, resolve, win32 } from 'node:path'
import type { DaemonClaudeAccountEnvironment } from '../../daemon/protocol/daemon-hello-protocol'
import { resolveSetupAgentSequenceLaunchCommand } from '../../../shared/agent-launch/startup/setup-agent-sequencing'
import { claudeConfigDirEnvPatch } from '../structured/launch/claude-config-dir-pin'
import { withClaudeAgentViewPlugin } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view-launch'
import type { AgentStartupShell } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { parseWslUncPath, toLinuxPath } from '../../../shared/file-access/wsl-paths'
import type { ClaudeCliLaunch } from '../cli-capabilities/claude-cli-flag-support'
import { resolvePosixStartupAccountEnv } from './claude-terminal-posix-command'
import { resolveWindowsStartupAccountEnv } from './claude-terminal-windows-command'

export type TerminalLaunch = {
  inheritedAccountEnv?: DaemonClaudeAccountEnvironment | null
  envToDelete?: readonly string[]
  command?: string
  cwd?: string
  env: Record<string, string>
  shell: AgentStartupShell
  wsl?: { distro?: string }
}

export type TerminalAccountContext = ClaudeCliLaunch & {
  /** True when CLAUDE_CONFIG_DIR was explicitly configured (rather than defaulting to ~/.claude). */
  explicitConfigDir: boolean
}

export function claudeTerminalAccountContext(
  input: TerminalLaunch,
  requireDirectCommand = true
): TerminalAccountContext | null {
  const base = { ...process.env }
  if (input.inheritedAccountEnv !== undefined) {
    for (const key of Object.keys(base)) {
      if (['CLAUDE_CONFIG_DIR', 'WSLENV', 'HOME', 'USERPROFILE'].includes(key.toUpperCase())) {
        delete base[key]
      }
    }
    Object.assign(base, input.inheritedAccountEnv)
  }
  const inherited = { ...base, ...input.env }
  for (const key of input.envToDelete ?? []) {
    delete inherited[key]
  }
  let command = 'claude'
  let env: Record<string, string> = input.wsl
    ? {}
    : Object.fromEntries(
        Object.entries(inherited).filter(
          (entry): entry is [string, string] => entry[1] !== undefined
        )
      )
  let explicitConfigDir = Boolean(env.CLAUDE_CONFIG_DIR?.trim())
  // The login-shell folder carries startup-file exports; a daemon's diverging value is its own start's.
  if (
    (input.inheritedAccountEnv === undefined ||
      (input.inheritedAccountEnv !== null &&
        input.inheritedAccountEnv.CLAUDE_CONFIG_DIR === process.env.CLAUDE_CONFIG_DIR)) &&
    !input.wsl &&
    input.env.ORCA_CLAUDE_CONFIG_DIR &&
    !input.envToDelete?.includes('CLAUDE_CONFIG_DIR')
  ) {
    Object.assign(env, claudeConfigDirEnvPatch(input.env.ORCA_CLAUDE_CONFIG_DIR, { env }))
    explicitConfigDir ||= Boolean(env.CLAUDE_CONFIG_DIR?.trim())
  }
  if (input.wsl) {
    for (const token of inherited.WSLENV?.split(':') ?? []) {
      const [key, flags = ''] = token.split('/')
      if (
        !flags.includes('w') &&
        !['PATH', 'HOME', 'TMP', 'TEMP'].includes(key) &&
        inherited[key] !== undefined
      ) {
        env[key] = inherited[key]!
      }
    }
    const configDirection = inherited.WSLENV?.split(':')
      .find((token) => token.split('/')[0] === 'CLAUDE_CONFIG_DIR')
      ?.split('/')[1]
    if (inherited.CLAUDE_CONFIG_DIR && !configDirection?.includes('w')) {
      env.CLAUDE_CONFIG_DIR = inherited.CLAUDE_CONFIG_DIR
      explicitConfigDir = true
    }
    env.WSLENV = inherited.WSLENV ?? ''
  }

  let claudeConfigDirUnset = false
  let cdDirs: readonly string[] = []
  const startupCommand = resolveSetupAgentSequenceLaunchCommand(input.env, input.command)
  if (startupCommand) {
    const direct =
      withClaudeAgentViewPlugin(startupCommand, 'orca-probe', input.shell) !== startupCommand
    if (requireDirectCommand && !direct) {
      return null
    }
    if (input.shell === 'posix') {
      const resolved = resolvePosixStartupAccountEnv(
        startupCommand,
        {
          env,
          claudeConfigDirUnset: false,
          homeUnset: false,
          explicitConfigDir
        },
        Boolean(input.wsl)
      )
      if (resolved.kind === 'unknown') {
        return null
      }
      env = resolved.env
      claudeConfigDirUnset = resolved.claudeConfigDirUnset
      explicitConfigDir = resolved.explicitConfigDir
      cdDirs = resolved.cdDirs
      if (resolved.command) {
        command = resolved.command
      }
    } else {
      const resolved = resolveWindowsStartupAccountEnv(startupCommand, input.shell, {
        env,
        explicitConfigDir
      })
      if (resolved.kind === 'unknown') {
        return null
      }
      env = resolved.env
      claudeConfigDirUnset = resolved.claudeConfigDirUnset
      explicitConfigDir = resolved.explicitConfigDir
      cdDirs = resolved.cdDirs
      if (resolved.command) {
        command = resolved.command
      }
    }
  }

  if (
    input.inheritedAccountEnv === null &&
    !env.CLAUDE_CONFIG_DIR &&
    !(claudeConfigDirUnset && (env.HOME || env.USERPROFILE))
  ) {
    return null
  }
  // When `env -u CLAUDE_CONFIG_DIR` / `unset CLAUDE_CONFIG_DIR` cleared the override in WSL, we do not know
  // whether ORCA_CLAUDE_CONFIG_DIR matches the guest's default ~/.claude or a guest login-shell export.
  if (input.wsl && claudeConfigDirUnset && !env.CLAUDE_CONFIG_DIR) {
    return null
  }
  const unc = input.cwd ? parseWslUncPath(input.cwd) : null
  const distro = unc?.distro ?? input.wsl?.distro
  const baseCwd =
    input.wsl && input.cwd
      ? (unc?.linuxPath ?? toLinuxPath(input.cwd))
      : (input.cwd ?? process.cwd())
  const resolveCwd = input.wsl
    ? posix.resolve
    : input.shell !== 'posix' &&
        (/^[A-Za-z]:[\\/]/.test(baseCwd) || cdDirs.some((d) => /^[A-Za-z]:[\\/]/.test(d)))
      ? win32.resolve
      : resolve
  const cwd = cdDirs.length > 0 ? resolveCwd(baseCwd, ...cdDirs) : baseCwd
  const wslConfigWindowsOnly =
    input.wsl &&
    env.WSLENV?.split(':').some(
      (token) => token.split('/')[0] === 'CLAUDE_CONFIG_DIR' && token.split('/')[1]?.includes('w')
    )
  if (
    input.wsl &&
    (wslConfigWindowsOnly ||
      !cwd.startsWith('/') ||
      !(env.CLAUDE_CONFIG_DIR || input.env.ORCA_CLAUDE_CONFIG_DIR))
  ) {
    return null
  }
  const configured = env.CLAUDE_CONFIG_DIR || input.env.ORCA_CLAUDE_CONFIG_DIR
  const translatesConfig =
    input.wsl &&
    env.WSLENV?.split(':').some(
      (token) => token.split('/')[0] === 'CLAUDE_CONFIG_DIR' && token.split('/')[1]?.includes('p')
    )
  const guestConfig = translatesConfig && configured ? toLinuxPath(configured) : configured
  if (input.wsl && !translatesConfig && guestConfig && !env.CLAUDE_CONFIG_DIR) {
    // The guest restores only PATH and HOME, so the probe must be told the folder it is keyed by.
    env.CLAUDE_CONFIG_DIR = guestConfig
  }
  return {
    command,
    cwd,
    env,
    explicitConfigDir,
    ...(!input.wsl
      ? {
          accountConfigDir:
            env.CLAUDE_CONFIG_DIR?.trim() ||
            join(env.HOME || env.USERPROFILE || homedir(), '.claude')
        }
      : {}),
    ...(input.wsl
      ? {
          hostKey: `wsl:${distro ?? 'default'}`,
          accountConfigDir: guestConfig
        }
      : {})
  }
}
