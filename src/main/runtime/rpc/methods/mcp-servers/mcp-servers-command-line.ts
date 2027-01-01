// What a command line may do to the host's MCP server list: add and remove, each with approval. Any
// caller that isn't a person's window or phone counts as one, a caller of unknown identity included.
import { shownMcpServerTarget, visibleText } from '#shared/mcp-servers/mcp-server-shown-target'
import { BotToolUrl, type BotToolServer } from '#shared/bot-tools'
import type { McpServer } from '#shared/mcp-servers/mcp-servers'
import { fieldsSubstitute } from '#shared/mcp/agent-mcp-config-entry'
import type {
  McpServerAddParams,
  McpServerRemoveParams
} from '#shared/rpc-contract/mcp-servers-params'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { resolveBotToolInput } from '../../../../bots/tools/bot-tool-details'
import {
  addMcpServersFromCli,
  removeMcpServerFromCli
} from '../../../../mcp-servers/mcp-cli-approval'
import { removeMcpServer } from '../../../../mcp-servers/mcp-host-list'
import { mcpServersOfPaste } from '../../../../mcp-servers/mcp-server-paste'
import { McpServersError } from '../../../../mcp-servers/mcp-servers-error'
import { pluginCliAuditActor } from '../../../../plugins/cli/plugin-cli-approval'
import { isPersonRpcCaller, type RpcCallerIdentity } from '../../callers/rpc-caller-identity'
import type { RpcContext } from '../../core'
import { refuseFromLook } from '../bots/tools/tools-target'

export function peopleOnly(
  context: RpcContext
): asserts context is RpcContext & { caller: RpcCallerIdentity } {
  if (!isPersonRpcCaller(context)) {
    throw new McpServersError(
      'mcp_server_not_for_caller',
      'Change this in Orca, in Settings → MCP servers. The command line only adds and removes servers.'
    )
  }
}

/** Its address as it is read when it is contacted: every agent gets the one that is shown. */
const asRead = (server: BotToolServer): BotToolServer =>
  'url' in server ? { ...server, url: BotToolUrl.parse(new URL(server.url).href) } : server

/** Whether an agent would fill it in or, as Pi does with a leading `!`, run it: not what is shown.
 *  OpenCode fills in its config as one text, so one word can begin what a later one ends. */
const isFilledIn = (server: BotToolServer): boolean =>
  fieldsSubstitute(server, 'pi-json') || /\{(?:env|file):/.test(JSON.stringify(server))

export function addForCommandLine(
  params: McpServerAddParams,
  context: RpcContext
): Promise<McpServer[]> {
  refuseFromLook(params, context)
  const leftOut: string[] = []
  const nameMade: BotToolServer[] = []
  const read =
    'config' in params
      ? [resolveBotToolInput(params.config)]
      : mcpServersOfPaste(
          params.source,
          params.name,
          (name) => leftOut.push(visibleText(name) || 'the unnamed entry'),
          (server) => nameMade.push(server)
        )
  const given = read.map(asRead)
  const namedByCaller = 'source' in params && params.name !== undefined && given.length === 1
  // A name made from a command could show what the preview hides. An address's comes from its host.
  const hides = (server: BotToolServer) =>
    !('url' in server) && shownMcpServerTarget(server).hidden.length > 0
  if (!namedByCaller && nameMade.some(hides)) {
    throw new Error(
      'Nothing was changed: a server without a name has a start command that may hold a key, so it gets no name from it. Name it with --name, or in an mcpServers block.'
    )
  }
  leftOut.push(...given.filter(isFilledIn).map(({ name }) => name))
  // Settings lists what it found before it adds; here nobody would notice one missing.
  if (leftOut.length > 0) {
    throw new Error(
      `Nothing was changed: Orca can’t add ${leftOut.join(', ')} as written. It takes no SSE server, own OAuth client, tool filter, working folder, \${VAR}, {env:VAR} or argument or value that starts with !, none marked disabled, no two of one name and no second block of servers. Take it out and run the command again. One that starts with ! can be added in Settings → MCP servers.`
    )
  }
  if ('source' in params && params.name !== undefined && given.length > 1) {
    throw new Error(`One name can’t go to ${given.length} servers. Leave it out.`)
  }
  const { runtime } = context
  const projectNames = new Map<string, string>([
    ...runtime.parts.catalog.listRepos().map((repo) => [repo.id, repo.displayName] as const),
    ...runtime
      .listVisibleFolderWorkspaces()
      .map((folder) => [folderWorkspaceKey(folder.id), folder.name] as const)
  ])
  return addMcpServersFromCli(given, {
    approve: params.approve,
    actor: pluginCliAuditActor(context.caller),
    agentsOff: params.agentsOff ?? [],
    workspaces: params.workspaces,
    projectName: (key) => projectNames.get(key) ?? key,
    signal: context.signal
  })
}

export async function removeForCaller(
  params: McpServerRemoveParams,
  context: RpcContext
): Promise<{ removed: string }> {
  if (isPersonRpcCaller(context)) {
    await removeMcpServer(params.id)
  } else {
    refuseFromLook(params, context)
    await removeMcpServerFromCli(params.id, {
      approve: params.approve,
      actor: pluginCliAuditActor(context.caller)
    })
  }
  return { removed: params.id }
}
