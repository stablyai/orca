// `orca mcp add` and `orca mcp remove`. The host stops both until the call carries the approval code
// it gave (mcp-cli-approval.ts); this side only reads what to send and never prints a value back.
import type { McpServer, McpServerWorkspaces } from '#shared/mcp-servers/mcp-servers'
import { MCP_SERVERS_CLI_APPROVAL_RUNTIME_CAPABILITY } from '#shared/mcp-servers/mcp-servers-capability'
import {
  mcpServerKeyNames,
  shownMcpServerTarget
} from '#shared/mcp-servers/mcp-server-shown-target'
import { parseMcpServersPaste } from '#shared/bot-tool-paste'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { MCP_SERVER_SOURCE_MAX_LENGTH } from '#shared/rpc-contract/mcp-servers-params'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { readBodyFile } from '../arguments/command-body-input'
import { parseArgs } from '../arguments/args'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { mcpServerSummary } from './mcp-list'

const invalid = (message: string): RuntimeClientError =>
  new RuntimeClientError('invalid_argument', message)

/** The host's system. A host from before the approval would act at once, so it gets this question only. */
async function hostThatAsksFirst({ client }: HandlerContext): Promise<NodeJS.Platform> {
  const { capabilities, hostPlatform } = (await client.call<RuntimeStatus>('status.get')).result
  if (!capabilities?.includes(MCP_SERVERS_CLI_APPROVAL_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Update Orca on that host to add or remove MCP servers from the command line.'
    )
  }
  return hostPlatform ?? process.platform
}

/** Words typed without quotes are refused and never repeated: one of them may be a key. */
function assertOneArgument({ rawArgs = [] }: HandlerContext, hint: string): void {
  // The parser leaves `mcp add` or `mcp remove` in front of them.
  if (parseArgs(rawArgs).commandPath.length > 3) {
    throw invalid(hint)
  }
}

/** Text typed as an argument stands in shell history and process lists, so it may hold no key.
 *  Read as the host reads it: Windows keeps the backslashes in a start command. */
function assertNoKeyTyped(source: string, host: NodeJS.Platform): void {
  const unsafe: string[] = []
  const servers = parseMcpServersPaste(source, host, undefined, () => unsafe.push('an entry'))
  for (const server of servers) {
    unsafe.push(...mcpServerKeyNames(server), ...shownMcpServerTarget(server).hidden)
  }
  if (unsafe.length > 0) {
    throw invalid(
      `This may hold a key: ${unsafe.join(', ')}. Give the server with --file <path>, or --file - for stdin, so the key stays out of shell history and process lists.`
    )
  }
}

async function sourceFile(path: string, cwd: string): Promise<string> {
  const text = await readBodyFile(path, cwd)
  const from = path === '-' ? 'stdin' : path
  if (!text.trim()) {
    throw invalid(`${from} is empty.`)
  }
  if (text.length > MCP_SERVER_SOURCE_MAX_LENGTH) {
    throw invalid(`${from} is longer than ${MCP_SERVER_SOURCE_MAX_LENGTH} characters.`)
  }
  // What stands for a byte that isn't UTF-8: a key would be saved damaged.
  if (text.includes('\uFFFD')) {
    throw invalid(`${from} isn’t UTF-8 text.`)
  }
  return text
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
  const { repos } = (
    await client.call<Extract<RpcResultByMethod['repo.list'], { repos: unknown }>>('repo.list')
  ).result
  const { folderWorkspaces } = (await client.call('folderWorkspace.list')).result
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
  assertOneArgument(
    ctx,
    'Give one URL, or the start command as one argument in quotes, and flags such as --approve before any --. If it holds a key, use --file <path>, or --file - for stdin.'
  )
  const { flags, client, cwd, json } = ctx
  const typed = getPresentNonBlankStringFlag(flags, 'source')
  const file = getPresentNonBlankStringFlag(flags, 'file')
  if ((typed === undefined) === (file === undefined)) {
    throw invalid('Give a URL or start command, or --file <path|->, and not both.')
  }
  const platform = await hostThatAsksFirst(ctx)
  if (typed !== undefined) {
    assertNoKeyTyped(typed, platform)
  }
  const name = getPresentNonBlankStringFlag(flags, 'name')
  const agentsOff = splitFlag(ctx, 'agents-off')
  const projects = splitFlag(ctx, 'projects')
  const approve = getPresentNonBlankStringFlag(flags, 'approve')
  const response = await client.call<{ servers: McpServer[] }>('mcpServers.add', {
    source: typed ?? (await sourceFile(file!, cwd)),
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
  assertOneArgument(
    ctx,
    'Give one server name or id, in quotes if it has spaces, and --approve before any --.'
  )
  const { flags, client, json } = ctx
  const selector = getRequiredStringFlag(flags, 'name')
  await hostThatAsksFirst(ctx)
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
