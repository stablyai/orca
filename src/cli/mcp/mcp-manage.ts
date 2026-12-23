// `orca mcp add` and `orca mcp remove`. The host stops both until the call carries the approval code
// it gave (mcp-cli-approval.ts); this side only reads what to send and never prints a value back.
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { McpServer, McpServerWorkspaces } from '../../shared/mcp-servers/mcp-servers'
import { MCP_SERVERS_CLI_APPROVAL_RUNTIME_CAPABILITY } from '../../shared/mcp-servers/mcp-servers-capability'
import {
  MCP_HIDDEN_PART,
  mcpServerKeyNames,
  shownMcpServerTarget
} from '../../shared/mcp-servers/mcp-server-shown-target'
import { parseMcpServersPaste } from '../../shared/bot-tool-paste'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { RuntimeRepoList } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { assertHostCapability } from '../accounts/host-sign-in-driver'
import { readBodyFile } from '../arguments/command-body-input'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { mcpServerSummary } from './mcp-list'

const invalid = (message: string): RuntimeClientError =>
  new RuntimeClientError('invalid_argument', message)

/** A host from before the approval would act at once, so it is asked first and sent nothing else. */
const assertHostAsksFirst = (ctx: HandlerContext): Promise<void> =>
  assertHostCapability(
    ctx,
    MCP_SERVERS_CLI_APPROVAL_RUNTIME_CAPABILITY,
    'Update Orca on that host to add or remove MCP servers from the command line.'
  )

/** Text typed as an argument stands in shell history and process lists, so it may hold no key. */
function assertNoKeyTyped(source: string): void {
  const holdsKey = parseMcpServersPaste(source, process.platform).some(
    (server) =>
      mcpServerKeyNames(server).length > 0 || shownMcpServerTarget(server).includes(MCP_HIDDEN_PART)
  )
  if (holdsKey) {
    throw invalid(
      'Give headers, environment values, an address with a ? and anything that looks like a key with --file <path>, or --file - for stdin, so they stay out of shell history and process lists.'
    )
  }
}

function splitFlag(ctx: HandlerContext, name: string): string[] | undefined {
  const values = getPresentNonBlankStringFlag(ctx.flags, name)
    ?.split(',')
    .map((value) => value.trim())
  if (values?.includes('')) {
    throw invalid(`--${name} has an empty name between its commas.`)
  }
  return values
}

/** `--projects` as the list's own keys: a repo's id, or `folder:<id>`. */
async function onlyProjects(
  { client }: HandlerContext,
  selectors: readonly string[]
): Promise<McpServerWorkspaces> {
  const { repos } = (await client.call<RuntimeRepoList>('repo.list')).result
  const { folderWorkspaces } = (
    await client.call<{ folderWorkspaces: FolderWorkspace[] }>('folderWorkspace.list')
  ).result
  const known = [
    ...repos.map((repo) => ({ key: repo.id, name: repo.displayName })),
    ...folderWorkspaces.map((folder) => ({ key: folderWorkspaceKey(folder.id), name: folder.name }))
  ]
  const on = selectors.map((selector) => {
    const byKey = known.filter(({ key }) => key === selector)
    const matches = byKey.length > 0 ? byKey : known.filter(({ name }) => name === selector)
    if (matches.length !== 1) {
      throw invalid(
        matches.length === 0
          ? `No project named ${selector} on this Orca host. See \`orca repo list\`.`
          : `${matches.length} projects are named ${selector}. Use an id: ${matches.map(({ key }) => key).join(', ')}.`
      )
    }
    return matches[0]!.key
  })
  return { later: false, on: [...new Set(on)], off: [] }
}

const add: CommandHandler = async (ctx) => {
  const { flags, client, cwd, json } = ctx
  const typed = getPresentNonBlankStringFlag(flags, 'source')
  const file = getPresentNonBlankStringFlag(flags, 'file')
  if ((typed === undefined) === (file === undefined)) {
    throw invalid('Give a URL or start command, or --file <path|->, and not both.')
  }
  if (typed !== undefined) {
    assertNoKeyTyped(typed)
  }
  await assertHostAsksFirst(ctx)
  const name = getPresentNonBlankStringFlag(flags, 'name')
  const agentsOff = splitFlag(ctx, 'agents-off')
  const projects = splitFlag(ctx, 'projects')
  const approve = getPresentNonBlankStringFlag(flags, 'approve')
  const response = await client.call<{ servers: McpServer[] }>('mcpServers.add', {
    source: typed ?? (await readBodyFile(file!, cwd)),
    ...(name ? { name } : {}),
    ...(agentsOff ? { agentsOff } : {}),
    ...(projects ? { workspaces: await onlyProjects(ctx, projects) } : {}),
    ...(approve ? { approve } : {}),
    ...callerChat()
  })
  const servers = response.result.servers.map((server) => ({
    ...mcpServerSummary(server),
    needsSignIn: server.signIn?.state === 'signed-out'
  }))
  printResult({ ...response, result: { servers } }, json, (result) =>
    result.servers
      .map((server) =>
        server.needsSignIn
          ? `Added ${server.name}. Sign in to it in Orca, in Settings → MCP servers.`
          : `Added ${server.name}.`
      )
      .join('\n')
  )
}

const remove: CommandHandler = async (ctx) => {
  const { flags, client, json } = ctx
  const selector = getRequiredStringFlag(flags, 'name')
  await assertHostAsksFirst(ctx)
  const { servers } = (await client.call<{ servers: McpServer[] }>('mcpServers.list', {})).result
  const server =
    servers.find(({ name }) => name === selector) ?? servers.find(({ id }) => id === selector)
  if (!server) {
    throw new RuntimeClientError(
      'mcp_server_gone',
      `No MCP server named ${selector} on this Orca host. See \`orca mcp list\`.`
    )
  }
  const approve = getPresentNonBlankStringFlag(flags, 'approve')
  const response = await client.call('mcpServers.remove', {
    id: server.id,
    ...(approve ? { approve } : {}),
    ...callerChat()
  })
  const removed = { id: server.id, name: server.name }
  printResult({ ...response, result: { removed } }, json, () => `Removed ${removed.name}.`)
}

export const MCP_MANAGE_HANDLERS: Record<string, CommandHandler> = {
  'mcp add': add,
  'mcp remove': remove
}
