import { posix, win32 } from 'node:path'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { findOptionOccurrence } from '../../../shared/cli/command-option-occurrence'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import {
  parseWslUncPath,
  toWindowsWslUncPath,
  windowsDrivePathToLinux,
  wslUncPathToLinux
} from '../../../shared/file-access/wsl-paths'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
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
  { cwd, distro, tokens }: { cwd: string | null; distro: string; tokens: readonly string[] }
): Promise<AgentOwnMcpConfig | null> {
  if (
    agent === 'claude' &&
    findOptionOccurrence(tokens, ['--strict-mcp-config'], true, [], 0, false)
  ) {
    return null
  }
  const userEnv: NodeJS.ProcessEnv = {}
  const forwarded = (readEnvironmentVariable(env, 'WSLENV', 'win32') ?? '').split(':')
  for (const key of CONFIG_PATH_KEYS[agent] ?? []) {
    const value = readEnvironmentVariable(env, key, 'win32')?.trim()
    if (!value) {
      continue
    }
    const entry = forwarded.find((token) => token.split('/')[0] === key)
    const flags = entry?.split('/')[1] ?? ''
    const daemonForwards =
      key === 'CODEX_HOME' || key === 'CLAUDE_CONFIG_DIR' || key === 'OPENCODE_CONFIG_DIR'
    if (flags.includes('w') || (!entry && !daemonForwards)) {
      continue
    }
    const guestPath =
      wslUncPathToLinux(value, distro) ??
      (flags.includes('p') ? wslGuestDrivePath(distro, value) : null) ??
      (/^\/(?!\/)/.test(value) ? value : null)
    if (guestPath) {
      userEnv[key] = toWindowsWslUncPath(posix.normalize(guestPath), distro)
    }
  }
  // Keep a cold home probe off the launch critical path after the read budget expires.
  const cachedHome = getCachedWslHome(distro)
  const home =
    cachedHome ??
    (process.platform === 'win32'
      ? await withTimeout(getWslHomeAsync(distro), WSL_CONFIG_READ_BUDGET_MS, null)
      : null)
  const guestHome = home && (wslUncPathToLinux(home, distro) ?? windowsDrivePathToLinux(home))
  // A Claude profile pointer can select a different home from the guest default.
  const unknownClaudeProfile =
    agent === 'claude' && env[CLAUDE_PROFILE_POINTER_ENV] && !userEnv.CLAUDE_CONFIG_DIR
  const homeDir = guestHome && !unknownClaudeProfile ? toWindowsWslUncPath(guestHome, distro) : null
  return withTimeout(
    (agent === 'codex'
      ? trustedCodexCwd(cwd, homeDir, userEnv, tokens)
      : Promise.resolve(cwd)
    ).then((projectCwd) => agentOwnMcpConfig(agent, userEnv, projectCwd, { distro, homeDir })),
    WSL_CONFIG_READ_BUDGET_MS,
    null
  )
}
