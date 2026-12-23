// The stop a command line meets before it adds or removes a server: the first call changes nothing,
// says what would change and gives a fingerprint; the same call with it goes ahead. It stops
// mistakes and leaves a log line. It is no lock: a program running as this user can repeat the call.
import { createHash, createHmac } from 'node:crypto'
import type { BotToolServer } from '../../shared/bot-tools'
import {
  ALL_MCP_SERVER_WORKSPACES,
  MCP_SERVER_AGENTS,
  normalizeMcpAgentId,
  type McpServer,
  type McpServerWorkspaces
} from '../../shared/mcp-servers/mcp-servers'
import {
  MCP_HIDDEN_PART,
  mcpServerKeyNames,
  shownMcpServerTarget,
  visibleText
} from '../../shared/mcp-servers/mcp-server-shown-target'
import {
  PLUGIN_APPROVAL_REQUIRED_CODE,
  PLUGIN_APPROVAL_STALE_CODE
} from '../../shared/plugins/approval/plugin-cli-approval'
import { botToolCredentialsReader } from '../bots/bot-tool-credentials'
import { botToolSignInStatusOf } from '../bots/tool-oauth/bot-tool-oauth-tokens'
import { entryById, removeMcpServer, serverVersion, type HostEntry } from './mcp-host-list'
import { addMcpServers, assertMcpServerNamesFree } from './mcp-host-list-add'
import { mcpHostListFolder } from './mcp-host-list-folder'
import { assertNotFromPlugin } from './mcp-plugin-server-mark'
import { mcpServerSetKeySecret } from './mcp-server-set-key-secret'

type Kind = 'http' | 'command'
type ApprovalRequest = {
  action: 'add' | 'remove'
  approvalFingerprint: string
  approveFlag: string
  servers: { name: string; transport: Kind; target?: string; keyNames: string[] }[]
  nextSteps: string[]
}
export type McpCliCall = {
  /** The fingerprint the call carries. */
  approve: string | undefined
  /** Who calls, for the log. */
  actor: `cli:${string}`
}

/** Passed to the CLI with its `data`, as a plugin's approval is. */
class McpApprovalRequiredError extends Error {
  readonly code: string
  constructor(
    message: string,
    readonly data: ApprovalRequest,
    stale: boolean
  ) {
    super(message)
    this.name = 'McpApprovalRequiredError'
    this.code = stale ? PLUGIN_APPROVAL_STALE_CODE : PLUGIN_APPROVAL_REQUIRED_CODE
  }
}

const kindOf = (server: BotToolServer): Kind => ('url' in server ? 'http' : 'command')
const listed = (values: readonly string[]): string => values.join(', ')

function assertApproved(
  given: string | undefined,
  request: Pick<ApprovalRequest, 'action' | 'approvalFingerprint' | 'servers'>,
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
  throw new McpApprovalRequiredError(
    [lead, ...lines].join('\n'),
    {
      ...request,
      approveFlag,
      nextSteps: [
        `Confirm with your user first, unless they already asked for exactly this.`,
        `To ${action} it, run the same command again with ${approveFlag}`
      ]
    },
    stale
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
  const servers = given.map((server) => ({
    name: server.name,
    transport: kindOf(server),
    target: shownMcpServerTarget(server),
    keyNames: mcpServerKeyNames(server)
  }))
  // Everything that decides what runs or is reached; a script may keep it, so a key's value isn't in it.
  const covered = JSON.stringify([
    'orca-mcp-add-v1',
    given.map((server) => [
      server.name,
      ...('url' in server ? ['http', server.url] : ['command', server.command, server.args]),
      mcpServerKeyNames(server)
    ]),
    agentsOff,
    [later, [...on].sort(), [...off].sort()]
  ])
  const approvalFingerprint = `add1-${createHash('sha256').update(covered).digest('hex').slice(0, 32)}`
  assertApproved(call.approve, { action: 'add', approvalFingerprint, servers }, [
    ...servers.map(
      ({ name, target, keyNames }) =>
        `- ${name}: ${target}${keyNames.length > 0 ? ` (keys: ${listed(keyNames)})` : ''}`
    ),
    `Projects: ${projectsLine({ later, on, off }, call.projectName)}`,
    `Agents: all${agentsOff.length > 0 ? ` except ${listed(agentsOff)}` : ''}`,
    'Every later session of these agents starts or contacts it; running chats get it on their next turn.',
    'The code covers all of this, but not the values of keys. It stops mistakes and is no lock.'
  ])
  let added: McpServer[] = []
  await audited(call, 'mcpServers.add', given, folder, async () => {
    added = await addMcpServers(
      given,
      { nameGiven: true, signal: call.signal, workspaces: call.workspaces, agentsOff },
      folder
    )
  })
  return added
}

/** What is saved for a server and ends with it, by name only. */
function savedWith(server: BotToolServer, folder: string): { keyNames: string[]; line: string } {
  const id = 'url' in server ? server.credential : undefined
  const saved = id ? botToolCredentialsReader(folder) : null
  if (id && saved?.unreadable(id)) {
    return { keyNames: [], line: 'a saved key or sign-in that doesn’t open on this computer' }
  }
  const headers = id ? saved?.credential(id)?.headers : undefined
  const keyNames = headers ? Object.keys(headers).sort() : mcpServerKeyNames(server)
  const signIn = botToolSignInStatusOf(id ? (saved?.oauth(id) ?? null) : null)
  const inside = shownMcpServerTarget(server).includes(MCP_HIDDEN_PART)
    ? `the key in its ${'url' in server ? 'address' : 'command'}`
    : 'no keys'
  const line = listed([
    keyNames.length > 0 ? `its keys (${listed(keyNames)})` : inside,
    signIn && signIn.state !== 'signed-out' ? 'its sign-in' : 'no sign-in'
  ])
  return { keyNames, line }
}

/** Removes a server for a command line, once `call` carries the fingerprint of it as it stands. */
export async function removeMcpServerFromCli(
  id: string,
  call: McpCliCall,
  folder = mcpHostListFolder()
): Promise<void> {
  // Keyed: it covers saved values too, and a plain digest of one could be guessed.
  const secret = await mcpServerSetKeySecret()
  const fingerprintOf = ({ server, extras }: HostEntry): string => {
    const covered = JSON.stringify([
      'orca-mcp-remove-v1',
      id,
      serverVersion(folder, server),
      extras
    ])
    return `rm1-${createHmac('sha256', secret).update(covered).digest('hex').slice(0, 32)}`
  }
  const check = (entry: HostEntry): void => {
    assertNotFromPlugin(entry.extras)
    const { server } = entry
    const transport = kindOf(server)
    const { keyNames, line } = savedWith(server, folder)
    assertApproved(
      call.approve,
      {
        action: 'remove',
        approvalFingerprint: fingerprintOf(entry),
        servers: [{ name: server.name, transport, keyNames }]
      },
      [
        `- ${server.name} (${transport === 'http' ? 'address' : 'command'})`,
        `Goes with it: ${line}. There is no undo.`,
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
