// Claude Code takes servers for one run from a 0600 file passed as `--mcp-config=<path>`, as a plain
// `claude` terminal or an Agent Teams lead started by `orca claude-teams`.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, win32 } from 'node:path'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { getCachedWslHome } from '../../wsl/discovery/wsl-home-cache'
import { claudeServerConfig } from '../../bots/bot-tools-claude'
import { forgetClaudeNeedsAuth } from '../../claude/configuration/claude-needs-auth-cache'
import {
  claudeRefusesMcpConfig,
  effectiveLaunchEnv,
  launchFileBasename,
  launchFilePath,
  NOT_PLAIN,
  platformOf,
  skip,
  withArgs,
  type TerminalMcpAdapter,
  type TerminalMcpDelivery,
  type TerminalMcpLaunch
} from './terminal-mcp-delivery'
import { resolveWslDistroName } from './terminal-mcp-wsl-servers'

const POINTER_READ_TIMEOUT_MS = 5_000

/** Returns trimmed pointer contents, `''` if absent/unreadable, or `null` if aborted so callers skip fallback. */
async function readPointerFile(pointerFile: string): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), POINTER_READ_TIMEOUT_MS)
  timer.unref?.()
  try {
    return (await readFile(pointerFile, { encoding: 'utf8', signal: controller.signal })).trim()
  } catch {
    return controller.signal.aborted ? null : ''
  } finally {
    clearTimeout(timer)
  }
}

function envValue(
  env: Readonly<Record<string, string>>,
  name: string,
  caseInsensitive: boolean
): string | undefined {
  if (!caseInsensitive) {
    return env[name]?.trim() || undefined
  }
  const upper = name.toUpperCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper) {
      return value.trim() || undefined
    }
  }
  return undefined
}

function sameConfigDir(a: string, b: string, win32Style: boolean): boolean {
  const norm = (value: string): string => {
    const stripped = (win32Style ? value.replaceAll('/', '\\') : value).replace(/[\\/]+$/, '')
    return win32Style ? stripped.toLowerCase() : stripped
  }
  return norm(a) === norm(b)
}

function hasPaneConfigOverride(
  configured: string | undefined,
  injected: string | undefined,
  userDir: string | undefined,
  win32Style: boolean
): boolean {
  return (
    configured !== undefined &&
    (!injected || !sameConfigDir(configured, injected, win32Style)) &&
    (!userDir || !sameConfigDir(configured, userDir, win32Style))
  )
}

function wslRelativePath(home: string, relativePath: string): string | null {
  if (!relativePath || relativePath.split(/[\\/]/).includes('..')) {
    return null
  }
  return win32.join(home, relativePath)
}

function wslConfigDir(guestPath: string, home: string | undefined, distro: string): string | null {
  if (guestPath.startsWith('/')) {
    return toWindowsWslPath(guestPath, distro)
  }
  return home && guestPath.startsWith('~/') ? wslRelativePath(home, guestPath.slice(2)) : null
}

/** The config dir this launch's Claude runs with, matching its pane's `claude` shell function;
 *  in WSL, using only an already-cached guest home so launches never spawn a cold `wsl.exe` probe. */
async function launchConfigDir(launch: TerminalMcpLaunch): Promise<string | null> {
  if (!launch.wsl) {
    const win = process.platform === 'win32'
    const env = effectiveLaunchEnv(launch)
    const configured = envValue(env, 'CLAUDE_CONFIG_DIR', win)
    const homeDir = envValue(env, win ? 'USERPROFILE' : 'HOME', win) ?? homedir()
    const defaultDir = join(homeDir, '.claude')
    const pointer = envValue(env, CLAUDE_PROFILE_POINTER_ENV, win)
    const injected = envValue(env, CLAUDE_INJECTED_CONFIG_DIR_ENV, win)
    const userDir = envValue(env, CLAUDE_USER_CONFIG_DIR_ENV, win)
    if (!pointer || hasPaneConfigOverride(configured, injected, userDir, win)) {
      const chosen = configured ?? userDir
      return chosen ? (isAbsolute(chosen) ? chosen : null) : defaultDir
    }
    const pointerFile = pointer.startsWith('~/') ? join(homeDir, pointer.slice(2)) : pointer
    const routed = await readPointerFile(pointerFile)
    if (routed === null) {
      return null
    }
    if (routed) {
      return isAbsolute(routed) ? routed : null
    }
    return userDir ? (isAbsolute(userDir) ? userDir : null) : defaultDir
  }
  // Snapshot env synchronously before the caller mutates launch.env after deliver() returns.
  const wslDistro = launch.wsl.distro
  const configured = envValue(launch.env, 'CLAUDE_CONFIG_DIR', false)
  const pointer = envValue(launch.env, CLAUDE_PROFILE_POINTER_ENV, false)
  const injected = envValue(launch.env, CLAUDE_INJECTED_CONFIG_DIR_ENV, false)
  const userDir = envValue(launch.env, CLAUDE_USER_CONFIG_DIR_ENV, false)
  const distro = await resolveWslDistroName(wslDistro)
  if (!distro) {
    return null
  }
  const home = getCachedWslHome(distro)
  if (!pointer || hasPaneConfigOverride(configured, injected, userDir, false)) {
    const chosen = configured ?? userDir
    return chosen ? wslConfigDir(chosen, home, distro) : home ? win32.join(home, '.claude') : null
  }
  // A WSL pane's account pointer is relative to the guest home and names a guest path.
  const pointerFile = pointer.startsWith('~/')
    ? home
      ? wslRelativePath(home, pointer.slice(2))
      : null
    : pointer.startsWith('/')
      ? toWindowsWslPath(pointer, distro)
      : null
  const routed = pointerFile ? await readPointerFile(pointerFile) : ''
  if (routed === null) {
    return null
  }
  if (routed) {
    return routed.startsWith('/') ? toWindowsWslPath(routed, distro) : null
  }
  return userDir ? wslConfigDir(userDir, home, distro) : home ? win32.join(home, '.claude') : null
}

async function deliverToClaude(
  adapter: TerminalMcpAdapter,
  launch: TerminalMcpLaunch,
  executable: string
): Promise<TerminalMcpDelivery> {
  if (await claudeRefusesMcpConfig(launch, executable)) {
    return skip('Claude Code’s organization settings refuse --mcp-config', true)
  }
  const platform = platformOf(launch)
  const mcpServers = Object.fromEntries(
    launch.servers.map((server) => [server.name, claudeServerConfig(server, platform)])
  )
  const path = await launchFilePath(launch, 'claude', { mcpServers })
  // One token: --mcp-config takes every value after it, so a prompt after it would be read as one.
  // After the launch's own options: Claude Code can refuse an option after a userData path (#69344).
  const command =
    path &&
    withArgs(
      launch,
      adapter.executables,
      [`--mcp-config=${path}`],
      adapter.launcher?.subcommand,
      'claude'
    )
  if (!command) {
    return skip(NOT_PLAIN)
  }
  const names = Object.keys(mcpServers)
  void launchConfigDir(launch)
    .then((configDir) => (configDir ? forgetClaudeNeedsAuth(configDir, names) : undefined))
    .catch(() => {})
  const launchFile = launchFileBasename(path)
  return { delivered: true, command, tokenInEnv: true, ...(launchFile ? { launchFile } : {}) }
}

export const claude: TerminalMcpAdapter = {
  agent: 'claude',
  executables: ['claude'],
  wsl: true,
  deliver(launch, executable) {
    return deliverToClaude(this, launch, executable)
  }
}

/** `orca claude-teams` passes its args on to the lead's `claude`, which replays --mcp-config on each
 *  teammate's command line; the relay env reaches teammates through the team's env. */
export const claudeAgentTeams: TerminalMcpAdapter = {
  agent: 'claude',
  executables: ['orca', 'orca-dev', 'orca-ide'],
  launcher: { subcommand: 'claude-teams', runs: 'claude' },
  // Agent Teams runs in neither WSL nor Windows (tui-agent-config.ts).
  wsl: false,
  deliver(launch, executable) {
    return deliverToClaude(this, launch, executable)
  }
}
