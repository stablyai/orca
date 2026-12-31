// What `orca mcp connect` bridges an agent to, decided on the host for the session that started it.
// Only this host's own agents ask (the bridge always runs beside them), and never a Look around or a
// bot that hasn't opted in to the host list: those sessions get no host servers at launch either.
import {
  mcpServerWorkspaceKeyOf,
  normalizeMcpAgentId,
  type McpServerConnection
} from '#shared/mcp-servers/mcp-servers'
import type { BotController } from '../bots/core/bot-controller'
import { botHomeFolder } from '../bots/workspaces/bot-home'
import type { BotLookAroundStore } from '../bots/look-around/bot-look-around-store'
import { botOfCaller, botOfToken } from '../bots/access/bot-of-caller'
import { resolveBotMcpWorkspaceKey } from '../bots/workspaces/bot-project-session-context'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import type { WorkspaceLookupsPart } from '../runtime/workspaces/catalog/workspace-lookups-part'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import {
  botToolRelay,
  MCP_HOST_LIST_RELAY_OWNER,
  relayToolUrl,
  type BotToolRelay
} from '../bots/tool-relay/bot-tool-relay'
import { isAbsolute } from 'node:path'
import { readAgentProjectMcpServerNames } from './agent-configs/agent-mcp-config-read'
import { MCP_CONFIG_AGENTS } from './agent-configs/agent-mcp-config-locations'
import { relayProcessUrl } from '../bots/tool-relay/bot-tool-relay-grants'
import { mcpServerForLaunch } from './mcp-host-list-launch'
import { sharedMcpProcessServer } from './mcp-shared-process-servers'
import { mcpHostListFolder } from './mcp-host-list-folder'
import { McpServersError } from './mcp-servers-error'

export type McpConnectCaller = {
  id: string
  agent: string
  workspaceId: string | null
  /** The agent's folder; a server its own project files name runs from there instead. */
  cwd?: string
  botToken?: string
  callerSessionId?: string
  pairedDeviceId?: string
}

type CallerRuntime = {
  parts: {
    bots: {
      records: Pick<BotController, 'enabled' | 'list'>
      lookAround: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'>
    }
    catalog: Pick<WorkspaceLookupsPart, 'listRepos'>
  }
  listProjects?: () => readonly Project[]
  listVisibleProjectHostSetups?: () => readonly ProjectHostSetup[]
}

const notForCaller = (message: string): McpServersError =>
  new McpServersError('mcp_server_not_for_caller', message)

/** Where the caller's session may take servers from, and who owns its relay token. */
function callerTarget(
  runtime: CallerRuntime,
  caller: McpConnectCaller,
  relay: Pick<BotToolRelay, 'botOf'>
): { workspace: { key: string | null }; relayOwner: string; botFolder: string | undefined } {
  if (caller.pairedDeviceId !== undefined) {
    throw notForCaller('Only agents on this host connect to its MCP servers.')
  }
  const session = caller.callerSessionId
  if (
    session &&
    (runtime.parts.bots.lookAround.botOfLook(session) !== null ||
      runtime.parts.bots.lookAround.botOfTidyUp(session) !== null)
  ) {
    throw notForCaller('A read-only session gets no MCP servers.')
  }
  const byToken = botOfToken(runtime, caller.botToken, undefined, relay)
  if (byToken.kind === 'ended') {
    throw notForCaller('This bot run’s Orca token has ended.')
  }
  // An agent that starts its MCP servers with a bare environment drops the token and session id;
  // its working folder still names the bot's home.
  const bot =
    byToken.kind === 'bot'
      ? byToken.bot
      : (botOfCaller(runtime, session, undefined) ??
        (runtime.parts.bots.records.enabled()
          ? botOfHomeWorkspace(runtime.parts.bots.records.list(), caller.workspaceId)
          : null))
  if (bot) {
    if (!bot.hostMcpServers) {
      throw notForCaller(`${bot.name} doesn’t use this host’s MCP servers.`)
    }
    // Derive scope from the host's bot record (bound project primary repo, or bot home folder) so a caller cannot spoof another workspace.
    return {
      workspace: { key: resolveBotMcpWorkspaceKey(bot, runtime) },
      relayOwner: bot.id,
      botFolder: botHomeFolder(bot)
    }
  }
  return {
    workspace: {
      key: caller.workspaceId === null ? null : mcpServerWorkspaceKeyOf(caller.workspaceId)
    },
    relayOwner: MCP_HOST_LIST_RELAY_OWNER,
    botFolder: undefined
  }
}

/** Every server name the agent's own project files in `cwd` define (`.cursor/mcp.json`, `.mcp.json`, etc.). */
async function projectNamesIn(agent: string, cwd: string): Promise<Set<string>> {
  const normalized = normalizeMcpAgentId(agent)
  const configAgent = MCP_CONFIG_AGENTS.find((known) => known === normalized)
  if (!configAgent || !isAbsolute(cwd)) {
    return new Set()
  }
  return readAgentProjectMcpServerNames(configAgent, cwd)
}

export async function mcpServerConnection(
  runtime: CallerRuntime,
  caller: McpConnectCaller,
  deps: {
    relay?: Pick<BotToolRelay, 'grant'> &
      Partial<Pick<BotToolRelay, 'botOf' | 'hostRevocationGeneration'>>
    folder?: string
  } = {}
): Promise<McpServerConnection> {
  const relay = deps.relay ?? botToolRelay
  const { botOf } = relay
  const tokenRelay: Pick<BotToolRelay, 'botOf'> = botOf
    ? { botOf: (token) => botOf.call(relay, token) }
    : botToolRelay
  const { workspace, relayOwner } = callerTarget(runtime, caller, tokenRelay)
  const hostGen = relay.hostRevocationGeneration?.(relayOwner)
  const folder = deps.folder ?? mcpHostListFolder()
  const entry = await mcpServerForLaunch(caller.id, caller.agent, workspace, folder)
  if (
    !entry ||
    (caller.cwd && (await projectNamesIn(caller.agent, caller.cwd)).has(entry.server.name))
  ) {
    return { on: false }
  }
  const { server, onDemand } = entry
  // A client's name filter cannot check the inner target of call_tool.
  if (onDemand) {
    const { agentOwnMcpConfig } = await import('./agent-own-mcp-server-names')
    const own = await agentOwnMcpConfig(caller.agent, process.env, caller.cwd ?? null)
    if (
      own.disabledBridged.includes(server.name) ||
      own.restrictedBridged.includes(server.name) ||
      own.folderDisabled.has(server.name)
    ) {
      return { on: false }
    }
  }
  const mode = onDemand ? { onDemand } : {}
  const viaRelay = async (address: (origin: string) => string) => {
    // Re-check owner, opt-in, and revocation generation right before granting so a delete or disable wins.
    const latest = callerTarget(runtime, caller, tokenRelay)
    if (
      latest.relayOwner !== relayOwner ||
      (hostGen !== undefined && relay.hostRevocationGeneration?.(latest.relayOwner) !== hostGen)
    ) {
      throw notForCaller('This bot no longer uses this host’s MCP servers.')
    }
    const { origin, token } = await relay.grant(
      latest.relayOwner,
      {
        ...(latest.botFolder ? { bot: latest.botFolder } : {}),
        host: folder
      },
      hostGen === undefined ? {} : { hostRevocationGeneration: hostGen }
    )
    return {
      on: true as const,
      ...mode,
      url: address(origin),
      headers: { authorization: `Bearer ${token}` }
    }
  }
  if (!('url' in server)) {
    // A command Orca runs once for every agent is reached through the relay, as chats reach it.
    return (await sharedMcpProcessServer(caller.id, folder))?.name === server.name
      ? viaRelay((origin) => relayProcessUrl(origin, caller.id))
      : { on: true, ...mode, command: server.command, args: server.args, env: server.env ?? {} }
  }
  if (!server.credential) {
    // Header values live in the credential store; one still in the file was never moved, so it
    // never launches (as SessionMcpTools refuses it).
    return Object.keys(server.headers ?? {}).length > 0
      ? { on: false }
      : { on: true, ...mode, url: server.url, headers: {} }
  }
  const { credential } = server
  return viaRelay((origin) => relayToolUrl(origin, 'host', credential))
}
