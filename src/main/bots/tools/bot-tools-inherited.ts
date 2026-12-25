// Inherited MCP tools from the bot owner's agent config, and the names an own tool cannot take.
import type { BotInheritedTool } from '../../../shared/bot-tools'
import { acpLaunchSpecFor } from '../../acp/launch/acp-launch-registry'
import { agentOwnMcpConfig } from '../../mcp-servers/agent-own-mcp-server-names'
import { readClaudeOwnerTools } from './bot-tools-claude'
import { readCodexOwnedToolNames } from './bot-tools-codex'
import { hasBotToolsCli, type BotToolsHome } from './bot-tools-home'

type EffectiveServerState = { disabled: boolean; orcaOwned: boolean; listedOff: boolean }

/** The inherited tools, and the names an own tool can't take. */
export async function ownerServers(
  cli: BotToolsHome
): Promise<{ inherited: BotInheritedTool[]; taken: ReadonlySet<string> }> {
  if (hasBotToolsCli(cli)) {
    if (cli.agent === 'claude') {
      return await readClaudeOwnerTools(cli.accountHome, cli.folder)
    }
    if (!cli.accountHome) {
      return { inherited: [], taken: new Set() }
    }
    const [effective, scanned] = await Promise.all([
      ownServersEffective('codex', { CODEX_HOME: cli.accountHome }, null),
      readCodexOwnedToolNames(cli.accountHome)
    ])
    // Codex merges a bot's server into the owner's of its name, and a switched-off one stays off.
    // Union the line-scanner names so malformed TOML elsewhere in config.toml still reserves them.
    return {
      inherited: enabledUserServers(effective),
      taken: new Set([...effective.keys(), ...scanned])
    }
  }
  const launched =
    cli.env || cli.openCodeRelease
      ? { env: cli.env, openCodeRelease: cli.openCodeRelease }
      : await cli.resolveLaunch?.()
  const env = launched?.env ?? scrubbedProcessEnv(cli.agent)
  const effective = await ownServersEffective(cli.agent, env, cli.folder, launched?.openCodeRelease)
  const inherited = enabledUserServers(effective)
  const taken = new Set<string>()
  for (const [name, state] of effective) {
    // Active entries (user or Orca bridge) and name-list disables collide with a same-named own tool.
    if (!state.disabled || state.listedOff) {
      taken.add(name)
    }
  }
  return { inherited, taken }
}

/**
 * The tools the bot gets from its owner's own agent config, as its chats load them: the servers
 * kept on (Claude Code's plugins too). Codex reads the account its turns run on; another agent
 * reads the files its launch environment names, the bot folder's and OpenCode's inline config.
 */
export async function inheritedTools(cli: BotToolsHome): Promise<BotInheritedTool[]> {
  return (await ownerServers(cli)).inherited
}

/** Server names already reserved by the owner's agent config for this bot. */
export async function takenAgentToolNames(cli: BotToolsHome): Promise<ReadonlySet<string>> {
  return (await ownerServers(cli)).taken
}

function scrubbedProcessEnv(agent: string): NodeJS.ProcessEnv {
  const scrub = acpLaunchSpecFor(agent)?.scrubEnvironment
  if (!scrub) {
    return process.env
  }
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  for (const key of scrub(env, process.env)) {
    delete env[key]
  }
  return env
}

/**
 * Effective state for each server in the agent's config: later files win, OpenCode 1 deep-merges
 * unset switches/transports, and ownership follows the effective entry.
 */
async function ownServersEffective(
  agent: string,
  env: NodeJS.ProcessEnv,
  cwd: string | null,
  openCodeRelease?: 1 | 2
): Promise<Map<string, EffectiveServerState>> {
  const { entries, folderDisabled } = await agentOwnMcpConfig(agent, env, cwd, {
    asLaunched: true,
    openCodeRelease
  })
  const effective = new Map<string, EffectiveServerState>()
  for (const entry of entries) {
    const prev = effective.get(entry.name)
    const listedOff = folderDisabled.has(entry.name) || entry.listedOff === true
    const disabled =
      listedOff || (entry.keepsEarlierSwitch ? (prev?.disabled ?? false) : entry.disabled)
    const orcaOwned = entry.keepsEarlierTransport
      ? (prev?.orcaOwned ?? false)
      : entry.orcaOwned === true
    effective.set(entry.name, { disabled, orcaOwned, listedOff })
  }
  return effective
}

const enabledUserServers = (
  effective: ReadonlyMap<string, EffectiveServerState>
): BotInheritedTool[] =>
  [...effective].flatMap(([name, state]) => (state.disabled || state.orcaOwned ? [] : [{ name }]))
