// The stop a command line meets before it adds or removes a server: the first call changes nothing,
// says what would change and gives a fingerprint; the same call with it goes ahead. It stops
// mistakes and leaves a log line. It is no lock: a program running as this user can repeat the call.
import { createHmac } from 'node:crypto'
import type { BotToolServer } from '../../shared/bot-tools'
import {
  ALL_MCP_SERVER_WORKSPACES,
  MCP_SERVER_AGENTS,
  normalizeMcpAgentId,
  type McpServer,
  type McpServerWorkspaces
} from '../../shared/mcp-servers/mcp-servers'
import {
  mcpServerKeyNames,
  shownMcpServerTarget,
  visibleText
} from '../../shared/mcp-servers/mcp-server-shown-target'
import {
  PLUGIN_APPROVAL_REQUIRED_CODE,
  PLUGIN_APPROVAL_STALE_CODE,
  PluginCliError
} from '../../shared/plugins/approval/plugin-cli-approval'
import { botToolCredentialsReader } from '../bots/tools/bot-tool-credentials'
import { botToolSignInStatusOf } from '../bots/tool-oauth/bot-tool-oauth-tokens'
import { entryById, removeMcpServer, serverVersion, type HostEntry } from './mcp-host-list'
import { addMcpServers, assertMcpServerNamesFree } from './mcp-host-list-add'
import { mcpHostListFolder } from './mcp-host-list-folder'
import { pluginMarkOf } from './mcp-plugin-server-mark'
import { mcpServerSetKeySecret } from './mcp-server-set-key-secret'
import { McpServersError } from './mcp-servers-error'

type Kind = 'http' | 'command'
type ApprovalRequest = {
  action: 'add' | 'remove'
  approvalFingerprint: string
  servers: { name: string; transport: Kind; target?: string; keyNames: string[] }[]
}
export type McpCliCall = {
  /** The fingerprint the call carries. */
  approve: string | undefined
  /** Who calls, for the log. */
  actor: `cli:${string}`
}

const kindOf = (server: BotToolServer): Kind => ('url' in server ? 'http' : 'command')
const listed = (values: readonly string[]): string => values.join(', ')

/** Keyed, since it covers what is hidden too: a plain digest would confirm a guess at that
 *  anywhere. Here one call still tests one guess. */
async function fingerprinter(kind: 'add1' | 'rm1'): Promise<(covered: unknown) => string> {
  const secret = await mcpServerSetKeySecret()
  return (covered) => {
    const hmac = createHmac('sha256', secret).update(`orca-mcp-${kind}`).update('\0')
    return `${kind}-${hmac.update(JSON.stringify(covered)).digest('hex').slice(0, 32)}`
  }
}

function assertApproved(
  given: string | undefined,
  request: ApprovalRequest,
  lines: readonly string[]
): void {
  const { action, approvalFingerprint } = request
  if (given === approvalFingerprint) {
    return
  }
  const stale = given !== undefined
  const approveFlag = `--approve ${approvalFingerprint}`
  const lead = stale
    ? `Nothing was changed: that code is for something else, or something changed since. This is what the command would ${action} now:`
    : `Nothing was changed. This is what the command would ${action}:`
  throw new PluginCliError(
    stale ? PLUGIN_APPROVAL_STALE_CODE : PLUGIN_APPROVAL_REQUIRED_CODE,
    [lead, ...lines].join('\n'),
    {
      ...request,
      approveFlag,
      nextSteps: [
        `Confirm with your user first, unless they already asked for exactly this.`,
        `To ${action} it, run the same command again with ${approveFlag}`
      ]
    }
  )
}

/** Logged before and after, so a change that can't be logged isn't made. */
async function audited(
  call: McpCliCall,
  method: string,
  servers: readonly BotToolServer[],
  folder: string,
  work: () => Promise<void>
): Promise<void> {
  // Loaded late: startup chunks stay independent of plugins.
  const { PluginAuditLog } = await import('../plugins/logging/plugin-audit-log')
  const log = new PluginAuditLog(folder)
  const what = listed(servers.map((server) => `${server.name} (${kindOf(server)})`))
  const entry = { actor: call.actor, method, summary: `${what} --approve ${call.approve}` }
  await log.record({ ...entry, ts: Date.now(), outcome: 'attempt' })
  try {
    await work()
  } catch (error) {
    await log.record({ ...entry, ts: Date.now(), outcome: 'error' }).catch(() => undefined)
    throw error
  }
  await log.record({ ...entry, ts: Date.now(), outcome: 'ok' }).catch(() => undefined)
}

function knownAgents(agents: readonly string[]): string[] {
  const known: readonly string[] = MCP_SERVER_AGENTS
  const named = [...new Set(agents.map(normalizeMcpAgentId))].sort()
  const unknown = named.filter((agent) => !known.includes(agent))
  if (unknown.length > 0) {
    throw new Error(
      `This Orca host gives MCP servers to no agent named ${listed(unknown)}. Agents: ${listed(known)}.`
    )
  }
  return named
}

function projectsLine(
  { later, on, off }: McpServerWorkspaces,
  nameOf: (key: string) => string
): string {
  const names = (keys: readonly string[]) => listed(keys.map((key) => visibleText(nameOf(key))))
  if (!later) {
    return on.length > 0 ? `only ${names(on)}` : 'none'
  }
  return `all, also ones added later${off.length > 0 ? `, except ${names(off)}` : ''}`
}

/** Adds `given` for a command line, once `call` carries the fingerprint of exactly this request. */
export async function addMcpServersFromCli(
  given: readonly BotToolServer[],
  call: McpCliCall & {
    agentsOff: readonly string[]
    workspaces: McpServerWorkspaces | undefined
    projectName: (key: string) => string
    signal: AbortSignal | undefined
  },
  folder = mcpHostListFolder()
): Promise<McpServer[]> {
  const agentsOff = knownAgents(call.agentsOff)
  await assertMcpServerNamesFree(given, folder)
  const { later, on, off } = call.workspaces ?? ALL_MCP_SERVER_WORKSPACES
  const targets = given.map(shownMcpServerTarget)
  const servers = given.map((server, i) => ({
    name: server.name,
    transport: kindOf(server),
    target: targets[i]!.text,
    keyNames: mcpServerKeyNames(server)
  }))
  // Everything that decides what runs or is reached.
  const approvalFingerprint = (await fingerprinter('add1'))([
    given.map((server) => [
      server.name,
      ...('url' in server ? ['http', server.url] : ['command', server.command, server.args]),
      mcpServerKeyNames(server)
    ]),
    agentsOff,
    [later, [...on].sort(), [...off].sort()]
  ])
  assertApproved(call.approve, { action: 'add', approvalFingerprint, servers }, [
    ...servers.map(
      ({ name, target, keyNames }) =>
        `- ${name}: ${target}${keyNames.length > 0 ? ` (keys: ${listed(keyNames)})` : ''}`
    ),
    `Projects: ${projectsLine({ later, on, off }, call.projectName)}`,
    `Agents: all${agentsOff.length > 0 ? ` except ${listed(agentsOff)}` : ''}`,
    ...(targets.some(({ hidden }) => hidden.length > 0)
      ? ['What is hidden may hold a key. Read it in the file.']
      : []),
    'Later sessions of these agents in these projects start or contact it; running chats get it on their next turn.',
    'The code covers all of this, hidden parts too, but not the values of named keys. It stops mistakes and is no lock.'
  ])
  let added: McpServer[] = []
  await audited(call, 'mcpServers.add', given, folder, async () => {
    added = await addMcpServers(
      given,
      { nameGiven: true, signal: call.signal, workspaces: call.workspaces, agentsOff },
      folder
    )
  })
  // As shown before: the list's own view holds the whole address and command.
  return added.map((server, i) => ({ ...server, detail: servers[i]!.target }))
}

/** What is saved for a server, by name only, and whether it ends with it. */
function savedWith(server: BotToolServer, folder: string): { keyNames: string[]; line: string } {
  const id = 'url' in server ? server.credential : undefined
  const saved = botToolCredentialsReader(folder)
  const credential = id ? saved.credential(id) : null
  const oauth = id ? saved.oauth(id) : null
  // Sealed elsewhere, damaged, in the store's older layout, or gone.
  if (id && !credential && !oauth) {
    const line =
      'Its saved key or sign-in is missing or doesn’t open on this computer. What is left of it stays on disk, and a sign-in isn’t revoked.'
    return { keyNames: [], line }
  }
  const keyNames = credential ? Object.keys(credential.headers).sort() : mcpServerKeyNames(server)
  const signIn = botToolSignInStatusOf(oauth)
  const inside = shownMcpServerTarget(server).hidden.length
    ? `what may be a key in its ${'url' in server ? 'address' : 'command'}`
    : 'no keys that Orca recognizes'
  const ending = listed([
    keyNames.length > 0 ? `its keys (${listed(keyNames)})` : inside,
    signIn && signIn.state !== 'signed-out' ? 'its sign-in' : 'no sign-in'
  ])
  const atProvider = oauth?.record.tokens
    ? ' Orca also tries to end that access at the provider, but doesn’t say if it fails.'
    : ''
  return { keyNames, line: `Goes with it: ${ending}.${atProvider}` }
}

/** Removes a server for a command line, once `call` carries the fingerprint of it as it stands. */
export async function removeMcpServerFromCli(
  id: string,
  call: McpCliCall,
  folder = mcpHostListFolder()
): Promise<void> {
  const fingerprintOf = await fingerprinter('rm1')
  const check = (entry: HostEntry): void => {
    const plugin = pluginMarkOf(entry.extras)
    if (plugin) {
      throw new McpServersError(
        'mcp_server_from_plugin',
        `${plugin.name} adds this server, so it goes only with that plugin.`
      )
    }
    const { server } = entry
    const transport = kindOf(server)
    const { keyNames, line } = savedWith(server, folder)
    assertApproved(
      call.approve,
      {
        action: 'remove',
        approvalFingerprint: fingerprintOf([id, serverVersion(folder, server), entry.extras]),
        servers: [{ name: server.name, transport, keyNames }]
      },
      [
        `- ${server.name} (${transport === 'http' ? 'address' : 'command'})`,
        `${line} There is no undo.`,
        'The code covers the server as it stands. It stops mistakes and is no lock.'
      ]
    )
  }
  const entry = await entryById(folder, id)
  check(entry)
  await audited(call, 'mcpServers.remove', [entry.server], folder, () =>
    removeMcpServer(id, folder, check)
  )
}
