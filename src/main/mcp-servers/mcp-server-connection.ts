// What `orca mcp connect` bridges an agent to, decided on the host for the session that started it.
// Only this host's own agents ask (the bridge always runs beside them), and never a Look around or a
// bot that hasn't opted in to the host list: those sessions get no host servers at launch either.
import {
  mcpServerWorkspaceKeyOf,
  normalizeMcpAgentId,
  type McpServerConnection
} from '../../shared/mcp-servers/mcp-servers'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { BotController } from '../bots/bot-controller'
import { botHomeFolder } from '../bots/bot-home'
import type { BotLookAroundStore } from '../bots/bot-look-around-store'
import { botOfCaller, botOfToken } from '../bots/bot-of-caller'
import { botOfHomeWorkspace, botOfSessionRecord } from '../../shared/bots/bot-homes'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  botToolRelay,
  MCP_HOST_LIST_RELAY_OWNER,
  relayToolUrl,
  type BotToolRelay
} from '../bots/tool-relay/bot-tool-relay'
import { isAbsolute } from 'node:path'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readAgentProjectMcpServerNames } from './agent-configs/agent-mcp-config-read'
import { MCP_CONFIG_AGENTS } from './agent-configs/agent-mcp-config-locations'
import { relayProcessUrl } from '../bots/tool-relay/bot-tool-relay-grants'
import { resolveBareEnvMcpCaller, type McpProcessParentRow } from './mcp-caller-session-pid'
import { mcpServerSnapshotForLaunch } from './mcp-host-list-launch'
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
  callerAttestation?: string
  pairedDeviceId?: string
}

export type CallerRuntime = {
  bots: Pick<BotController, 'enabled' | 'list'>
  lookAround: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'>
  ensureStructuredAgentSessionHost: () => Promise<unknown>
  listLocalTerminalRootProcesses: () => Promise<
    readonly { rootProcessId: number; worktreeId?: string }[]
  >
  consumeMcpCallerAttestation?: (token: string) => number | null
}

const notForCaller = (message: string): McpServersError =>
  new McpServersError('mcp_server_not_for_caller', message)

type CallerLookupDeps = {
  records?: readonly AgentSessionRecord[]
  verifiedNormalRootPids?: readonly number[]
  readProcessParents?: () => Promise<readonly McpProcessParentRow[] | null>
  consumeAttestation?: (token: string) => number | null
}

/** Where the caller's session may take servers from, and who owns its relay token. */
async function callerTarget(
  runtime: CallerRuntime,
  caller: McpConnectCaller,
  lookupDeps: CallerLookupDeps = {},
  verifiedCallerPid?: number
): Promise<{
  workspace: { key: string | null }
  relayOwner: string
  botFolder: string | undefined
}> {
  if (caller.pairedDeviceId !== undefined) {
    throw notForCaller('Only agents on this host connect to its MCP servers.')
  }
  const session = caller.callerSessionId
  if (
    session &&
    (runtime.lookAround.botOfLook(session) !== null ||
      runtime.lookAround.botOfTidyUp(session) !== null)
  ) {
    throw notForCaller('A read-only session gets no MCP servers.')
  }
  const byToken = botOfToken(runtime, caller.botToken, undefined)
  if (byToken.kind === 'ended') {
    throw notForCaller('This bot run’s Orca token has ended.')
  }
  const botsEnabled = runtime.bots.enabled()
  const bots = botsEnabled ? runtime.bots.list() : []

  if (
    byToken.kind !== 'bot' &&
    lookupDeps.records === undefined &&
    !getStructuredAgentSessionHost()
  ) {
    try {
      await runtime.ensureStructuredAgentSessionHost()
    } catch {
      if (botsEnabled || Boolean(session)) {
        throw notForCaller(
          'Could not verify session ownership while the session store is unavailable.'
        )
      }
    }
  }

  const allRecords =
    lookupDeps.records ?? getStructuredAgentSessionHost()?.deps.store.listRecords() ?? []
  const findRecord = (sessionId: string) =>
    lookupDeps.records?.find((entry) => entry.sessionId === sessionId) ??
    getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId) ??
    null

  let bot = byToken.kind === 'bot' ? byToken.bot : null
  if (!bot && session) {
    const record = findRecord(session)
    if (!record) {
      throw notForCaller('Could not verify whether this session belongs to an active bot.')
    }
    if (record.botId !== undefined) {
      if (!botsEnabled) {
        throw notForCaller('Bots are turned off on this host.')
      }
      if (!bots.some((entry) => entry.id === record.botId)) {
        throw notForCaller('This bot no longer exists.')
      }
    }
    bot =
      (botsEnabled ? botOfSessionRecord(bots, record) : null) ??
      botOfCaller(runtime, session, undefined) ??
      (botsEnabled ? botOfHomeWorkspace(bots, caller.workspaceId) : null)
  }

  if (
    !bot &&
    byToken.kind !== 'bot' &&
    !session &&
    (botsEnabled || allRecords.some((entry) => entry.botId !== undefined))
  ) {
    const localPtys =
      lookupDeps.verifiedNormalRootPids ??
      (
        await runtime
          .listLocalTerminalRootProcesses()
          .catch((): readonly { rootProcessId: number; worktreeId?: string }[] => [])
      )
        .filter(
          (pty) =>
            !pty.worktreeId ||
            (botOfHomeWorkspace(bots, pty.worktreeId) === null &&
              botOfHomeWorkspace(bots, folderWorkspaceKey(pty.worktreeId)) === null)
        )
        .map((pty) => pty.rootProcessId)
    const bareCaller = await resolveBareEnvMcpCaller({
      workspaceId: caller.workspaceId,
      callerPid: verifiedCallerPid,
      bots,
      records: lookupDeps.records ?? allRecords,
      verifiedNormalRootPids: localPtys,
      readProcessParents: lookupDeps.readProcessParents
    })
    if (bareCaller.kind === 'unverified') {
      throw notForCaller('Could not verify whether this MCP bridge belongs to an active bot.')
    }
    if (bareCaller.kind === 'verified-bot') {
      if (
        runtime.lookAround.botOfLook(bareCaller.record.sessionId) !== null ||
        runtime.lookAround.botOfTidyUp(bareCaller.record.sessionId) !== null
      ) {
        throw notForCaller('A read-only session gets no MCP servers.')
      }
      if (bareCaller.record.botId !== undefined) {
        if (!botsEnabled) {
          throw notForCaller('Bots are turned off on this host.')
        }
        if (!bots.some((entry) => entry.id === bareCaller.record.botId)) {
          throw notForCaller('This bot no longer exists.')
        }
      }
      bot = botOfSessionRecord(bots, bareCaller.record)
    }
  }
  if (bot) {
    if (!bot.hostMcpServers) {
      throw notForCaller(`${bot.name} doesn’t use this host’s MCP servers.`)
    }
    // A bot's home isn't one of the user's workspaces: it follows `workspaces.later` and owns its relay grant.
    return { workspace: { key: null }, relayOwner: bot.id, botFolder: botHomeFolder(bot) }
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
    relay?: Pick<BotToolRelay, 'grant'> & Partial<Pick<BotToolRelay, 'hostRevocationGeneration'>>
    folder?: string
  } & CallerLookupDeps = {}
): Promise<McpServerConnection> {
  if (caller.pairedDeviceId !== undefined) {
    throw notForCaller('Only agents on this host connect to its MCP servers.')
  }
  const consumeAttestation =
    deps.consumeAttestation ?? runtime.consumeMcpCallerAttestation?.bind(runtime)
  const verifiedCallerPid =
    caller.callerAttestation && consumeAttestation
      ? (consumeAttestation(caller.callerAttestation) ?? undefined)
      : undefined
  const initial = await callerTarget(runtime, caller, deps, verifiedCallerPid)
  const relay = deps.relay ?? botToolRelay
  const hostGen = relay.hostRevocationGeneration?.(initial.relayOwner)
  const folder = deps.folder ?? mcpHostListFolder()
  let cachedProjectNames: Set<string> | undefined
  const isAllowedForCaller = async (
    server: Awaited<ReturnType<typeof mcpServerSnapshotForLaunch>>['server']
  ) => {
    if (!server) {
      return false
    }
    if ('url' in server && !server.credential && Object.keys(server.headers ?? {}).length > 0) {
      // Header values live in the credential store; one still in the file was never moved, so it
      // never launches (as SessionMcpTools refuses it).
      return false
    }
    if (!caller.cwd) {
      return true
    }
    cachedProjectNames ??= await projectNamesIn(caller.agent, caller.cwd)
    return !cachedProjectNames.has(server.name)
  }

  let current = await mcpServerSnapshotForLaunch(caller.id, caller.agent, initial.workspace, folder)
  if (!(await isAllowedForCaller(current.server))) {
    return { on: false }
  }
  // Re-verify owner, opt-in, revocation generation, and host-list eligibility before EVERY `on: true` exit.
  const verifyGrantAndServerStillCurrent = async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const latest = await callerTarget(runtime, caller, deps, verifiedCallerPid)
      if (
        latest.relayOwner !== initial.relayOwner ||
        (hostGen !== undefined && relay.hostRevocationGeneration?.(latest.relayOwner) !== hostGen)
      ) {
        throw notForCaller('This bot no longer uses this host’s MCP servers.')
      }
      const rechecked = await mcpServerSnapshotForLaunch(
        caller.id,
        caller.agent,
        latest.workspace,
        folder
      )
      if (!(await isAllowedForCaller(rechecked.server)) || !rechecked.server) {
        return null
      }
      if (rechecked.version === current.version) {
        return { latest, server: rechecked.server, shared: rechecked.shared }
      }
      current = rechecked
    }
    return null
  }
  const verified = await verifyGrantAndServerStillCurrent()
  if (!verified) {
    return { on: false }
  }
  const { latest, server, shared } = verified
  const viaRelay = async (address: (origin: string) => string) => {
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
      url: address(origin),
      headers: { authorization: `Bearer ${token}` }
    }
  }
  if (!('url' in server)) {
    // A command Orca runs once for every agent is reached through the relay, as chats reach it.
    if (shared) {
      return viaRelay((origin) => relayProcessUrl(origin, caller.id))
    }
    return { on: true, command: server.command, args: server.args, env: server.env ?? {} }
  }
  if (!server.credential) {
    return { on: true, url: server.url, headers: {} }
  }
  const { credential } = server
  return viaRelay((origin) => relayToolUrl(origin, 'host', credential))
}
