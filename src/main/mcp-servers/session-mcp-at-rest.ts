// The `/mcp` tray's rows for a chat whose agent can't list its servers: before its first message,
// or an agent with no `/mcp` of its own. Orca knows what its next launch gets from the host list,
// and the agent's own servers from its config files.
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { onBotToolSignInChanged } from '../bots/tools/bot-tool-sign-in-changed'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type {
  AgentSessionMcpOrcaServer,
  AgentSessionMcpResult,
  AgentSessionMcpServer,
  AgentSessionMcpServerStatus
} from '#shared/agent-session/options/protocol/agent-session-mcp'
import { ORCA_MCP_SOURCE } from '#shared/agent-session/view/agent-session-mcp-server-presentation'
import { mcpServerWorkspaceKeyOf } from '#shared/mcp-servers/mcp-servers'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '#shared/shell/launch/environment-overlay'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'
import { botOwnTools } from '../bots/tools/bot-tools-file'
import { ompDefaultAgentDir, readOmpMcpServers } from '../omp/omp-mcp-servers'
import { agentAccountHomeEnv } from './agent-account-home-env'
import { agentOwnMcpConfig } from './agent-own-mcp-server-names'
import type { AgentMcpConfigName } from './agent-configs/agent-mcp-config-read'
import { isMcpAgentBlocked } from './mcp-agent-problems'
import { botToolsEpoch } from '../bots/tools/bot-tools-revision'
import { mcpHostListFolder } from './mcp-host-list-folder'
import { mcpHostListAtEpoch, mcpServerEntriesForLaunch } from './mcp-host-list-launch'
import { peekSessionHostMcpDelivered, sessionHostMcpDelivered } from './session-host-mcp-delivery'

type KnownMcpLaunch = {
  sessionId: string
  agent: string
  workspaceId: string
  /** Where its next launch runs; null when unknown, so no folder's files are read. */
  cwd: () => Promise<string | null>
  /** The account its next turn launches on. */
  accountHome: AgentSessionAccountHome | null
  /** Its agent is running (not merely starting). */
  running: boolean
  /** The agent answers `/mcp` itself. */
  manages: boolean
}

type RowStatus = 'not-started' | 'unreported'

/**
 * The agent's answer with the rows Orca knows. An agent at rest answers `not-running` (Claude) or
 * lists only its own (Codex); one with no `/mcp` of its own lists nothing, so Orca lists what it
 * launched with, none reported.
 */
export async function withKnownSessionMcpServers(
  answer: AgentSessionMcpResult,
  launch: KnownMcpLaunch
): Promise<AgentSessionMcpResult> {
  try {
    if (answer.status === 'ok') {
      // An agent at rest lists its own config, never Orca's servers its launch would add.
      if (launch.running) {
        return answer
      }
      const taken = new Set(answer.servers.map(({ name }) => name))
      return { ...answer, servers: [...answer.servers, ...(await orcaRows(launch, taken))] }
    }
    const listsNothing = answer.status === 'unsupported' && !launch.manages
    if (answer.status !== 'not-running' && !listsNothing) {
      return answer
    }
    const resting = answer.status === 'not-running' || !launch.running
    const servers = await knownRows(launch, resting ? 'not-started' : 'unreported')
    return { status: resting ? 'not-running' : 'ok', servers }
  } catch (error) {
    console.warn('[mcp-servers] the chat’s servers could not be read', error)
  }
  return answer
}

async function readOmpOwnMcpNames(env: NodeJS.ProcessEnv, cwd: string | null): Promise<string[]> {
  const defined: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      defined[key] = value
    }
  }
  const agentDir =
    readEnvironmentVariable(defined, 'PI_CODING_AGENT_DIR') ||
    ompDefaultAgentDir(homedir(), defined)
  // A non-existent folder avoids reading relative `.omp/mcp.json` when the chat's cwd is unknown.
  const projectDir = cwd ?? join(agentDir, '__orca_no_project__')
  const servers = await readOmpMcpServers({
    cwd: projectDir,
    env: overlayEnvironmentVariables(defined, { PI_CODING_AGENT_DIR: agentDir }, process.platform),
    version: '18.12.6'
  })
  return servers.map((server) => server.name)
}

async function knownRows(
  launch: KnownMcpLaunch,
  status: RowStatus
): Promise<AgentSessionMcpServer[]> {
  const env = agentAccountHomeEnv(launch.agent, launch.accountHome)
  const cwd = await launch.cwd()
  const config = await agentOwnMcpConfig(launch.agent, env, cwd)
  const ompNames = launch.agent === 'omp' ? await readOmpOwnMcpNames(env, cwd) : []
  const directBridged = acpLaunchSpecFor(launch.agent)?.directBridgedMcp === true
  const suppressed: ReadonlyMap<string, AgentSessionMcpServerStatus> = directBridged
    ? new Map([
        ...config.restrictedBridged.map((name) => [name, status] as const),
        ...config.disabledBridged.map((name) => [name, 'disabled'] as const)
      ])
    : new Map()
  const orca = await orcaRows(
    launch,
    new Set([...(directBridged ? config.enabledNames : config.names), ...ompNames]),
    new Set(directBridged ? [] : config.bridged),
    status,
    suppressed
  )
  // One row per file entry, Orca's own bridges left out (they show under Orca).
  const own = new Map<string, AgentSessionMcpServer>()
  for (const entry of config.entries) {
    if (!config.orcaOwned.has(entry.name)) {
      const disabled = entry.disabled || config.folderDisabled.has(entry.name)
      own.set(
        `${entry.scope}\0${entry.projectPath ?? ''}\0${entry.name}`,
        ownRow(launch.agent, entry, disabled ? 'disabled' : status)
      )
    }
  }
  for (const name of ompNames) {
    own.set(`omp\0${name}`, row(name, null, status))
  }
  return [...orca, ...own.values()]
}

/**
 * The host list's servers the chat gets: those `taken` by the agent's own names are skipped, as
 * delivery skips them, and those `bridged` reach it through Orca's entries in its own files. A
 * running agent has what its launch delivered.
 */
async function orcaRows(
  launch: KnownMcpLaunch,
  taken: ReadonlySet<string>,
  bridged: ReadonlySet<string> = new Set(),
  status: RowStatus = 'not-started',
  suppressed: ReadonlyMap<string, AgentSessionMcpServerStatus> = new Map()
): Promise<AgentSessionMcpServer[]> {
  const delivered = launch.running ? sessionHostMcpDelivered(launch.sessionId) : undefined
  // Its settings refuse them, it ignores a session's servers, or its launch got none.
  if (
    delivered === 'ignored' ||
    (delivered?.size === 0 && bridged.size === 0 && suppressed.size === 0) ||
    isMcpAgentBlocked(launch.agent) ||
    acpLaunchSpecFor(launch.agent)?.botToolsOff
  ) {
    return []
  }
  const folder = mcpHostListFolder()
  const key = mcpServerWorkspaceKeyOf(launch.workspaceId)
  const { entries } = await mcpServerEntriesForLaunch(launch.agent, { key }, folder)
  const servers = entries.map(({ server }) => server)
  // A running agent keeps what it launched with until it restarts, whatever the list says now.
  const heldNames = delivered
    ? servers.flatMap(({ name }) => (!taken.has(name) && suppressed.has(name) ? [name] : []))
    : []
  const names = delivered
    ? [...new Set([...delivered, ...bridged, ...heldNames])]
    : servers.flatMap(({ name }) => (!taken.has(name) || bridged.has(name) ? [name] : []))
  const shown = new Set(names)
  const heldStatus = (name: string): AgentSessionMcpServerStatus | undefined =>
    delivered?.has(name) || bridged.has(name) ? undefined : suppressed.get(name)
  // Sign-ins read for active rows only: each one opens a sealed entry.
  const signIns = readSignInsByName(
    servers.filter(({ name }) => shown.has(name) && !heldStatus(name)),
    folder
  )
  // The client checks at-rest rows and signs in to Orca-OAuth rows (at rest or running), by id.
  const orcaMeta = orcaMetaByName(entries, signIns)
  return names.map((name) => {
    const held = heldStatus(name)
    const signIn = signIns.get(name)
    const orca = held ? undefined : orcaMeta.get(name)
    const rowStatus = held ?? (signIn && signIn.state !== 'signed-in' ? 'needs-auth' : status)
    return { ...row(name, ORCA_MCP_SOURCE, rowStatus), ...(orca ? { orca } : {}) }
  })
}

type SignInCache = {
  folder: string
  epoch: number
  key: string
  signIns: ReadonlyMap<string, ReturnType<typeof botOwnTools>[number]['signIn']>
}
let signInCache: SignInCache | null = null
let signInSubscribed = false

function readSignInsByName(
  servers: Parameters<typeof botOwnTools>[0],
  folder: string
): ReadonlyMap<string, ReturnType<typeof botOwnTools>[number]['signIn']> {
  const withCreds = servers.filter((server) => 'credential' in server && server.credential)
  if (withCreds.length === 0) {
    return new Map()
  }
  if (!signInSubscribed) {
    signInSubscribed = true
    onBotToolSignInChanged((changedFolder) => {
      if (signInCache && resolve(signInCache.folder) === changedFolder) {
        signInCache = null
      }
    })
  }
  const epoch = botToolsEpoch(folder)
  const key = withCreds
    .map((server) => `${server.name}:${'credential' in server ? (server.credential ?? '') : ''}`)
    .join('\0')
  if (signInCache?.folder === folder && signInCache.epoch === epoch && signInCache.key === key) {
    return signInCache.signIns
  }
  const signIns = new Map(botOwnTools(withCreds, folder).map(({ name, signIn }) => [name, signIn]))
  signInCache = { folder, epoch, key, signIns }
  return signIns
}

function orcaMetaByName(
  entries: Awaited<ReturnType<typeof mcpServerEntriesForLaunch>>['entries'],
  signIns: ReadonlyMap<string, ReturnType<typeof botOwnTools>[number]['signIn']>
): ReadonlyMap<string, AgentSessionMcpOrcaServer> {
  return new Map(
    entries.flatMap(({ id, server }): [string, AgentSessionMcpOrcaServer][] =>
      id
        ? [
            [
              server.name,
              {
                id,
                url: 'url' in server ? server.url : null,
                signsIn: signIns.get(server.name) !== undefined
              }
            ]
          ]
        : []
    )
  )
}

/**
 * Orca metadata (id, url, signsIn) for each host server `sessionId` got in `result`, so a running
 * chat's `/mcp` tray can offer Orca's Sign in flow directly on Orca-OAuth rows.
 */
export async function readRunningOrcaMcpMeta(
  sessionId: string,
  agent: string,
  workspaceKey: string | null,
  result: AgentSessionMcpResult
): Promise<ReadonlyMap<string, AgentSessionMcpOrcaServer> | undefined> {
  const names = peekSessionHostMcpDelivered(sessionId)
  if (result.status !== 'ok' || !names || names.size === 0) {
    return undefined
  }
  const matched = new Set(
    result.servers.filter((server) => names.has(server.name)).map((server) => server.name)
  )
  if (matched.size === 0) {
    return undefined
  }
  const folder = mcpHostListFolder()
  const epoch = botToolsEpoch(folder)
  const { entries } = await mcpServerEntriesForLaunch(
    agent,
    { key: workspaceKey },
    folder,
    (listFolder) => mcpHostListAtEpoch(listFolder, epoch)
  )
  const shown = entries.filter(({ server }) => matched.has(server.name))
  if (shown.length === 0) {
    return undefined
  }
  const signIns = readSignInsByName(
    shown.map(({ server }) => server),
    folder
  )
  return orcaMetaByName(shown, signIns)
}

function ownRow(
  agent: string,
  { name, scope, projectPath }: AgentMcpConfigName,
  status: AgentSessionMcpServerStatus
): AgentSessionMcpServer {
  // Claude keeps a folder's own servers in its user file: its `/mcp` calls them local.
  const source =
    scope === 'project' ? 'project' : agent === 'claude' && projectPath ? 'local' : 'user'
  return row(name, source, status)
}

const row = (
  name: string,
  source: string | null,
  status: AgentSessionMcpServerStatus
): AgentSessionMcpServer => ({
  name,
  status,
  source,
  toolCount: null,
  error: null,
  canSignIn: false,
  canReconnect: false,
  canToggle: false
})
