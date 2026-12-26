// The host list's servers each chat actually got, after its agent's own same-named servers won, so
// its `/mcp` tray can show them as Orca's and an edit to one it didn't get never restarts it.
import { createHash } from 'node:crypto'
import type { McpCommandServer } from './mcp-shared-process-servers'
import type {
  AgentSessionMcpOrcaServer,
  AgentSessionMcpResult
} from '../../shared/agent-session/options/protocol/agent-session-mcp'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { ORCA_MCP_SOURCE } from '../../shared/agent-session/view/agent-session-mcp-server-presentation'
import type { SessionMcpTools } from './session-mcp-tools'
import { agentOwnMcpConfig } from './agent-own-mcp-server-names'
import { SIGN_IN_NEEDED } from '../bots/tool-relay/bot-tool-relay-sign-in-answer'
import { HOST_COPY } from '../../shared/host-copy/host-copy'

const delivered = new BoundedMap<string, ReadonlySet<string>>({ maxEntries: 2_000 })
// Keep configuration identity with the bounded delivery record, without holding on to env or args.
const commands = new WeakMap<ReadonlySet<string>, ReadonlyMap<string, string>>()
export function commandLaunchDigest(server: McpCommandServer): string {
  return createHash('sha256').update(JSON.stringify(server)).digest('hex')
}
export function deliveredCommandDigests(
  sessionId: string
): ReadonlyMap<string, string> | undefined {
  const names = delivered.peek(sessionId)
  return names && !ignoring.peek(sessionId) ? commands.get(names) : undefined
}

/** Chats whose agent ignores a session's servers: no host-list edit is theirs. */
const ignoring = new BoundedMap<string, true>({ maxEntries: 2_000 })

/**
 * Which host-list servers the chat got at its last launch: `'ignored'` when its agent took none
 * whatever the list said, undefined when not known (a launch read the bound pushed out). Read with
 * its launch record, so the two stay in the bound together.
 */
export function sessionHostMcpDelivered(
  sessionId: string
): ReadonlySet<string> | 'ignored' | undefined {
  const names = delivered.get(sessionId)
  return ignoring.get(sessionId) ? 'ignored' : names
}

/** The chat's agent takes none of the host list's servers this launch (managed settings refuse
 *  them, or it ignores a session's servers), so no edit to the list is the chat's. */
export function noteSessionIgnoresHostMcp(sessionId: string, ignores: boolean): void {
  if (ignores) {
    ignoring.set(sessionId, true)
  } else {
    ignoring.delete(sessionId)
  }
}

/**
 * `tools` without the host list's servers the agent's own config already names (`ownNames` reads
 * them, only when there are any), which would merge into or shadow its own; its own runs instead.
 * What's left is noted as the session's, for its tray.
 */
export async function deliverHostMcpServers(
  sessionId: string,
  agent: string,
  tools: SessionMcpTools,
  ownNames: () => Promise<
    | readonly string[]
    | { own: readonly string[]; bridged?: readonly string[]; excluded?: readonly string[] }
  >
): Promise<SessionMcpTools> {
  if (tools.hostNames.size === 0) {
    delivered.set(sessionId, tools.hostNames)
    return tools
  }
  const read = await ownNames()
  const own = 'own' in read ? read.own : read
  const ownSet = new Set(own)
  const excluded = 'own' in read ? (read.excluded ?? []) : []
  const excludedSet = new Set(excluded)
  // Bridged host servers reach the agent via Orca's entries in its own file, so they stay out of
  // session launch args while still counting as delivered by Orca for change/restart tracking.
  const bridged =
    'own' in read
      ? (read.bridged ?? []).filter(
          (name) => tools.hostNames.has(name) && !ownSet.has(name) && !excludedSet.has(name)
        )
      : []
  const { tools: kept, skipped } = tools.beside([...own, ...bridged, ...excluded])
  const shadowed = skipped.filter((name) => ownSet.has(name))
  if (shadowed.length > 0) {
    console.warn(
      `[mcp-servers] ${agent}'s own settings already have ${shadowed.join(', ')}; this session uses those instead of Orca's`
    )
  }
  const names = new Set([...kept.hostNames, ...bridged])
  const launched = new Map<string, string>()
  for (const server of kept.servers) {
    if (kept.hostNames.has(server.name) && 'command' in server) {
      launched.set(server.name, commandLaunchDigest(server))
    }
  }
  if (launched.size) {
    commands.set(names, launched)
  }
  delivered.set(sessionId, names)
  return kept
}

/** The delivered host server names for `sessionId` without refreshing LRU order. */
export function peekSessionHostMcpDelivered(sessionId: string): ReadonlySet<string> | undefined {
  return delivered.peek(sessionId)
}

/** The agent's answer with the servers this session got from the host's list under Orca's group. */
export function withOrcaMcpSource(
  sessionId: string,
  result: AgentSessionMcpResult,
  orcaByName?: ReadonlyMap<string, AgentSessionMcpOrcaServer>
): AgentSessionMcpResult {
  const names = delivered.peek(sessionId)
  if (result.status !== 'ok' || !names) {
    return result
  }
  return {
    ...result,
    servers: result.servers.map((server) => {
      if (!names.has(server.name)) {
        return server
      }
      const orca = orcaByName?.get(server.name)
      const tagged = {
        ...server,
        source: ORCA_MCP_SOURCE,
        ...(orca ? { orca, ...(orca.signsIn ? { canSignIn: false } : {}) } : {})
      }
      // Agents report the relay's "sign in" answer as a failed connect; Orca signs in, not the agent.
      return server.status === 'failed' && server.error?.includes(SIGN_IN_NEEDED)
        ? {
            ...tagged,
            status: 'needs-auth',
            error: null,
            canSignIn: false
          }
        : tagged
    })
  }
}

/** Orca's rows, the agent's or the ones Orca lists for it, marked when Orca removed or changed them since launch. */
export function withOrcaMcpChanges(
  result: AgentSessionMcpResult,
  changes: ReadonlyMap<string, 'removed' | 'changed'> | undefined
): AgentSessionMcpResult {
  if (result.status !== 'ok' || !changes || changes.size === 0) {
    return result
  }
  return {
    ...result,
    servers: result.servers.map((server) => {
      const change = server.source === ORCA_MCP_SOURCE ? changes.get(server.name) : undefined
      return change ? { ...server, orcaChange: change } : server
    })
  }
}

/** A reconnect to an Orca server the list no longer has would only fail again: say why instead. */
export function refuseRemovedOrcaReconnect(
  sessionId: string,
  server: string,
  changes: ReadonlyMap<string, 'removed' | 'changed'>
): AgentSessionMcpResult | null {
  return changes.get(server) === 'removed' && delivered.peek(sessionId)?.has(server)
    ? {
        status: 'failed',
        message: HOST_COPY.mcpServerRemoved
      }
    : null
}

/**
 * The launch's servers (`basis.toolServers()`) beside the ones `agent`'s own config files name in
 * `cwd`, and `also`. `hostOff`: the agent ignores a session's servers, so none of the host list's.
 */
export async function deliverHostMcpServersBesideConfig(
  basis: { record: { sessionId: string }; toolServers(relays?: boolean): Promise<SessionMcpTools> },
  agent: string,
  launch: {
    env: NodeJS.ProcessEnv
    cwd: string
    also?: readonly string[]
    hostOff?: boolean
    /** The agent runs under the terminal daemon. */
    relays?: boolean
    /** Deliver synced host-list bridge entries directly at session open instead of via file bridges. */
    directBridged?: boolean
  }
): Promise<SessionMcpTools> {
  const tools = await basis.toolServers(launch.relays === true)
  noteSessionIgnoresHostMcp(basis.record.sessionId, launch.hostOff === true)
  const offered = launch.hostOff ? tools.beside(tools.hostNames).tools : tools
  return deliverHostMcpServers(basis.record.sessionId, agent, offered, async () => {
    const config = await agentOwnMcpConfig(agent, launch.env, launch.cwd)
    return {
      own: [...(launch.also ?? []), ...config.names],
      bridged: launch.directBridged ? [] : config.bridged,
      ...(launch.directBridged
        ? { excluded: [...config.disabledBridged, ...config.restrictedBridged] }
        : {})
    }
  })
}
