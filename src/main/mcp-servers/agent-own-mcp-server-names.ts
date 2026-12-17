// The names an agent already uses for MCP servers in its own config (its user files and the
// launch folder's), which a server from the host's list must not take: Codex merges the two
// entries, and others replace or shadow one with the other.
import { homedir } from 'node:os'
import { posix, resolve } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../shared/file-access/cross-platform-path'
import { toWindowsWslUncPath } from '../../shared/file-access/wsl-paths'
import {
  readAgentMcpServerNames,
  type AgentMcpConfigName
} from './agent-configs/agent-mcp-config-read'
import { mcpHostServerNameOfEntry } from './agent-files/mcp-agent-file-entry'
import { MCP_CONFIG_AGENTS, type McpConfigAgent } from './agent-configs/agent-mcp-config-locations'

/** A chat agent whose config is another agent's files. */
const CONFIG_AGENT_OF: Readonly<Record<string, McpConfigAgent>> = { opencode2: 'opencode' }

const configAgentOf = (agent: string): McpConfigAgent | null =>
  CONFIG_AGENT_OF[agent] ?? MCP_CONFIG_AGENTS.find((known) => known === agent) ?? null

export type AgentOwnMcpConfig = {
  /** Names the agent's files hold here, readable entries or not; a name may repeat. */
  names: string[]
  /** Host-list servers Orca's own bridge entries in its files already serve. */
  bridged: string[]
  /** Bridged host servers whose file entry is disabled. */
  disabledBridged: string[]
  /** Bridged host servers whose file entry restricts tools (and is not disabled). */
  restrictedBridged: string[]
  /** Each entry here, Orca's own bridges among them (`orcaOwned`). */
  entries: AgentMcpConfigName[]
  /** Names of Orca's own bridge entries here. */
  orcaOwned: ReadonlySet<string>
  /** Names switched off in this folder whatever file defines them. */
  folderDisabled: ReadonlySet<string>
}

const NO_CONFIG: AgentOwnMcpConfig = {
  names: [],
  bridged: [],
  disabledBridged: [],
  restrictedBridged: [],
  entries: [],
  orcaOwned: new Set(),
  folderDisabled: new Set()
}

export async function agentOwnMcpServerNames(
  agent: string,
  env: NodeJS.ProcessEnv,
  cwd: string
): Promise<string[]> {
  const { names, bridged } = await agentOwnMcpConfig(agent, env, cwd)
  return [...new Set([...names, ...bridged])]
}

/** What `agent` loads from its user files and `cwd`'s (none of a folder's with a null `cwd`). */
export async function agentOwnMcpConfig(
  agent: string,
  env: NodeJS.ProcessEnv,
  cwd: string | null,
  wsl?: { distro: string; homeDir: string | null }
): Promise<AgentOwnMcpConfig> {
  const configAgent = configAgentOf(agent)
  if (!configAgent) {
    return NO_CONFIG
  }
  const homeDir = wsl ? wsl.homeDir : homedir()
  const context =
    homeDir === null
      ? null
      : {
          homeDir,
          env,
          platform: wsl ? ('win32' as const) : process.platform,
          forLaunch: true,
          readOnly: Boolean(wsl)
        }
  const compareKey = wsl
    ? (value: string): string => posix.normalize(value).replace(/\/$/, '') || '/'
    : (value: string): string =>
        normalizeRuntimePathForComparison(isWindowsAbsolutePathLike(value) ? value : resolve(value))
  const normalizedCwd = cwd === null ? null : compareKey(cwd)
  const projectPath = wsl && normalizedCwd ? toWindowsWslUncPath(normalizedCwd, wsl.distro) : cwd
  const inFolder = ({ projectPath }: { projectPath?: string }): boolean =>
    !projectPath || (normalizedCwd !== null && compareKey(projectPath) === normalizedCwd)
  // Every name the agent's files hold is taken, even one whose entry Orca can't read: Codex would
  // merge a same-named server into it. The agent loads Orca's own bridge entries too: one this Orca
  // keeps for a server (Grok's, Cursor's and Droid's files) already serves it, so the session isn't
  // given it a second time.
  // Claude's user file holds a block per folder it ever opened; only this one's is read.
  const { names, bridges, folderDisabled } = await readAgentMcpServerNames(configAgent, context, {
    ...(projectPath === null ? {} : { projectPath }),
    skipProject: (projectPath) => !inFolder({ projectPath })
  })
  const userDataPath = hasAppEnvironment() ? getAppEnvironment().getPath('userData') : null
  const bridged: string[] = []
  const disabledBridged: string[] = []
  const restrictedBridged: string[] = []
  const orcaOwned = new Set<string>()
  for (const bridge of bridges) {
    if (!inFolder(bridge)) {
      continue
    }
    orcaOwned.add(bridge.configName)
    const hostName = userDataPath
      ? mcpHostServerNameOfEntry(bridge.configName, bridge.env, userDataPath)
      : null
    if (hostName && hostName !== bridge.configName) {
      bridged.push(hostName)
      if (bridge.disabled || folderDisabled.has(bridge.configName)) {
        disabledBridged.push(hostName)
      } else if (bridge.restricted) {
        restrictedBridged.push(hostName)
      }
    }
  }
  const entries = names.filter(inFolder)
  return {
    names: entries.map(({ name }) => name),
    bridged,
    disabledBridged,
    restrictedBridged,
    entries,
    orcaOwned,
    folderDisabled
  }
}
