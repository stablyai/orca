import { posix, win32 } from 'node:path'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { tokenizeStartupCommand } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { findOptionOccurrence } from '../../../shared/cli/command-option-occurrence'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import {
  parseWslUncPath,
  toWindowsWslUncPath,
  windowsDrivePathToLinux,
  wslUncPathToLinux
} from '../../../shared/file-access/wsl-paths'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { isHostCodexHomeForWsl } from '../../pty/shell-startup/codex-home-wsl-env'
import { getCachedWslHome } from '../../wsl/discovery/wsl-home-cache'
import { getWslHomeAsync } from '../../wsl/discovery/wsl-home-probe'
import { agentOwnMcpConfig, type AgentOwnMcpConfig } from '../agent-own-mcp-server-names'
import { readAgentConfigText } from '../agent-configs/agent-config-file-write'
import { codexSourceHome } from '../agent-configs/agent-mcp-config-locations'
import { parseAgentMcpConfigText, valueAtKeyPath } from '../agent-configs/agent-mcp-config-read'
import { wslGuestDrivePath } from './terminal-mcp-launch-files'

const WSL_CONFIG_READ_BUDGET_MS = 1_000

const CONFIG_PATH_KEYS: Readonly<Record<string, readonly string[]>> = {
  claude: ['CLAUDE_CONFIG_DIR'],
  codex: ['CODEX_HOME'],
  opencode: ['OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG', 'XDG_CONFIG_HOME'],
  copilot: ['COPILOT_HOME'],
  amp: ['XDG_CONFIG_HOME'],
  pi: ['PI_CODING_AGENT_DIR']
}

function startupEnv(
  prefix: string,
  invocation: readonly string[]
): { env: Map<string, string | null>; unresolvedCwd: boolean } | null {
  const parsed = tokenizeStartupCommand(prefix, 'posix')
  const tokens = parsed.ok
    ? [...parsed.tokens.slice(parsed.tokens.lastIndexOf('&&') + 1), ...invocation]
    : invocation
  const env = new Map<string, string | null>()
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(token)
    if (assignment) {
      env.set(assignment[1], assignment[2])
      continue
    }
    if (posix.basename(token) === 'env') {
      while (tokens[index + 1] === '-u' && tokens[index + 2]) {
        env.set(tokens[index + 2], null)
        index += 2
      }
      if (tokens[index + 1] === '--') {
        index += 1
      } else if (tokens[index + 1]?.startsWith('-')) {
        return null
      }
      continue
    }
    // A cd still in the invocation was not resolved by the setup parser.
    return { env, unresolvedCwd: token.toLowerCase() === 'cd' }
  }
  return { env, unresolvedCwd: false }
}

function absoluteGuestConfigPath(value: string): string | null {
  return /^\/(?!\/)/.test(value) && !/[$`]/.test(value) ? posix.normalize(value) : null
}

function forwardedPath(
  key: string,
  value: string,
  distro: string,
  forwarded: ReadonlyMap<string, string>
): string | null | undefined {
  if (key === 'OPENCODE_CONFIG_DIR' && value.startsWith('/')) {
    return absoluteGuestConfigPath(value)
  }
  const flags = forwarded.get(key)
  if (flags?.includes('w')) {
    return undefined
  }
  if (key === 'CODEX_HOME' && isHostCodexHomeForWsl(value)) {
    const unc = parseWslUncPath(value)
    return unc?.distro === distro ? unc.linuxPath : undefined
  }
  if (flags?.includes('p')) {
    return (
      wslUncPathToLinux(value, distro) ??
      wslGuestDrivePath(distro, value) ??
      absoluteGuestConfigPath(value)
    )
  }
  if (flags !== undefined || key === 'CLAUDE_CONFIG_DIR' || key === 'CODEX_HOME') {
    return absoluteGuestConfigPath(value)
  }
  return undefined
}

export function wslConfigGuestCwd(
  path: string | undefined,
  distro: string | null
): string | undefined {
  if (!path) {
    return undefined
  }
  return (
    parseWslUncPath(path)?.linuxPath ??
    wslGuestDrivePath(distro, path) ??
    (/^\/(?!\/)/.test(path) ? path : undefined)
  )
}

async function trustedCodexCwd(
  cwd: string | null,
  homeDir: string | null,
  env: NodeJS.ProcessEnv,
  tokens: readonly string[]
): Promise<string | null> {
  if (!cwd || !homeDir || findOptionOccurrence(tokens, ['--cd', '-C'], true)) {
    return null
  }
  const home = codexSourceHome({ homeDir, env, platform: 'win32' })
  const text = await readAgentConfigText(win32.join(home, 'config.toml'), {
    recoverHeld: false
  }).catch(() => null)
  const config = text === null ? null : parseAgentMcpConfigText(text, 'toml')
  return valueAtKeyPath(config, ['projects', cwd, 'trust_level']) === 'trusted' ? cwd : null
}

export async function wslAgentOwnMcpConfig(
  agent: string,
  env: NodeJS.ProcessEnv,
  {
    cwd,
    distro,
    prefix,
    tokens
  }: { cwd: string | null; distro: string; prefix: string; tokens: readonly string[] }
): Promise<AgentOwnMcpConfig | null> {
  if (
    agent === 'claude' &&
    findOptionOccurrence(tokens, ['--strict-mcp-config'], true, [], 0, false)
  ) {
    return null
  }
  const startup = startupEnv(prefix, tokens)
  if (!startup) {
    return null
  }
  const { env: commandEnv, unresolvedCwd } = startup
  const userEnv: NodeJS.ProcessEnv = {}
  const forwarded = new Map(
    (readEnvironmentVariable(env, 'WSLENV', 'win32') ?? '').split(':').map((entry) => {
      const [name, flags = ''] = entry.split('/')
      return [name, flags]
    })
  )
  let unknownConfigRoot = false
  for (const key of ['HOME', ...(CONFIG_PATH_KEYS[agent] ?? [])]) {
    const commandValue = commandEnv.get(key)
    const value = (
      commandValue === undefined ? readEnvironmentVariable(env, key, 'win32') : commandValue
    )?.trim()
    if (!value) {
      continue
    }
    const guestPath =
      commandValue === undefined
        ? forwardedPath(key, value, distro, forwarded)
        : absoluteGuestConfigPath(value)
    if (guestPath === null) {
      unknownConfigRoot = true
    }
    if (guestPath) {
      userEnv[key] = toWindowsWslUncPath(posix.normalize(guestPath), distro)
    }
  }
  if (agent === 'claude') {
    const key = 'CLAUDE_CODE_CUSTOM_OAUTH_URL'
    const commandValue = commandEnv.get(key)
    const flags = forwarded.get(key)
    if (commandValue !== undefined) {
      userEnv[key] = commandValue ?? undefined
    } else if (flags !== undefined && !flags.includes('w')) {
      userEnv[key] = readEnvironmentVariable(env, key, 'win32')
    }
  }
  // Keep a cold home probe off the launch critical path after the read budget expires.
  const cachedHome = getCachedWslHome(distro)
  const home =
    userEnv.HOME ??
    cachedHome ??
    (!unknownConfigRoot && process.platform === 'win32'
      ? await withTimeout(getWslHomeAsync(distro), WSL_CONFIG_READ_BUDGET_MS, null)
      : null)
  const guestHome = home && (wslUncPathToLinux(home, distro) ?? windowsDrivePathToLinux(home))
  // A Claude profile pointer can select a different home from the guest default.
  const unknownClaudeProfile =
    agent === 'claude' && env[CLAUDE_PROFILE_POINTER_ENV] && !userEnv.CLAUDE_CONFIG_DIR
  const homeDir =
    guestHome && !unknownConfigRoot && !unknownClaudeProfile
      ? toWindowsWslUncPath(guestHome, distro)
      : null
  const projectCwd = unresolvedCwd ? null : cwd
  return withTimeout(
    (agent === 'codex'
      ? trustedCodexCwd(projectCwd, homeDir, userEnv, tokens)
      : Promise.resolve(projectCwd)
    ).then((configCwd) => agentOwnMcpConfig(agent, userEnv, configCwd, { distro, homeDir })),
    WSL_CONFIG_READ_BUDGET_MS,
    null
  )
}
