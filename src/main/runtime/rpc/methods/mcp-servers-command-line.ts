// What a command line may do to the host's MCP server list: add and remove, each with approval. Any
// caller that isn't a person's window or phone counts as one, a caller of unknown identity included.
import type { BotToolServer } from '../../../../shared/bot-tools'
import type { McpServer } from '../../../../shared/mcp-servers/mcp-servers'
import type {
  McpServerAddParams,
  McpServerRemoveParams
} from '../../../../shared/rpc-contract/mcp-servers-params'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { addMcpServersFromCli, removeMcpServerFromCli } from '../../../mcp-servers/mcp-cli-approval'
import { removeMcpServer } from '../../../mcp-servers/mcp-host-list'
import { McpServersError } from '../../../mcp-servers/mcp-servers-error'
import { pluginCliAuditActor } from '../../../plugins/cli/plugin-cli-approval'
import { isPersonRpcCaller } from '../callers/rpc-caller-identity'
import type { RpcContext } from '../core'
import { refuseFromLook } from './bots-tools-target'

export function peopleOnly(context: RpcContext): void {
  if (!isPersonRpcCaller(context)) {
    throw new McpServersError(
      'mcp_server_not_for_caller',
      'Change this in Orca, in Settings → MCP servers. The command line only adds and removes servers.'
    )
  }
}

export function addForCommandLine(
  given: readonly BotToolServer[],
  params: McpServerAddParams,
  context: RpcContext
): Promise<McpServer[]> {
  refuseFromLook(params, context)
  if ('source' in params && params.name !== undefined && given.length > 1) {
    throw new Error(`One name can’t go to ${given.length} servers. Leave it out.`)
  }
  const { runtime } = context
  const projectNames = new Map<string, string>([
    ...runtime.listRepos().map((repo) => [repo.id, repo.displayName] as const),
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
