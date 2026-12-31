// `orca mcp connect <id> --agent <agent>`: the entry Orca keeps in Grok's, Cursor's and Droid's own
// MCP file. It asks the Orca its entry pins (ORCA_USER_DATA_PATH) which server that is for this
// session and bridges the agent's stdio to it. It never opens Orca, and never writes to stdout
// anything but the protocol: a failure is one line on stderr.
import type { McpServerConnection } from '#shared/mcp-servers/mcp-servers'
import {
  ORCA_ACP_DIRECT_MCP_AGENT_ENV,
  readInjectedAgentSessionId,
  readInjectedBotToken
} from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { errorMessage } from '#shared/errors/error-message'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { isLaunchedByAnotherRuntime } from '../runtime/connection/runtime-source-fence'
import { mcpCallerWorkspace } from './mcp-caller-workspace'
import { runMcpCommandBridge } from './mcp-command-launch'
import { readOrcaCliVersion } from '../cli-version'
import { bridgeMcpServer } from '../../main/mcp-servers/agent-files/mcp-connect-bridge'

function normalizeConnectError(error: unknown): unknown {
  if (
    error instanceof RuntimeClientError &&
    error.code === 'runtime_unavailable' &&
    error.message.startsWith('Could not read Orca runtime metadata')
  ) {
    return new RuntimeClientError('runtime_unavailable', "Orca isn't running.")
  }
  return error
}

/** The host's answer; any refusal (a Look around, an older host) is a server with no tools. */
async function readConnection(
  client: RuntimeClient,
  params: {
    id: string
    agent: string
    cwd: string
    given: { workspace: string | undefined; outside: boolean }
  }
): Promise<McpServerConnection> {
  if (isLaunchedByAnotherRuntime(process.env, client.userDataPath)) {
    // Another Orca's session (its pane, chat or bot) also loads this Orca's entries from the shared
    // file; its workspace and caller ids mean nothing here, so it gets that Orca's servers only.
    return { on: false }
  }
  const botToken = readInjectedBotToken()
  const callerSessionId = readInjectedAgentSessionId()
  try {
    const workspaceId = await mcpCallerWorkspace(client, params.cwd, params.given)
    if (workspaceId === undefined) {
      // A server may be off in one of the workspaces: offer none rather than guess.
      return { on: false }
    }
    const response = await client.call('mcpServers.connect', {
      id: params.id,
      agent: params.agent,
      workspaceId,
      cwd: params.cwd,
      ...(botToken ? { botToken } : {}),
      ...(callerSessionId ? { callerSessionId } : {})
    })
    return response.result
  } catch (error) {
    if (error instanceof RuntimeRpcFailureError) {
      return { on: false }
    }
    throw normalizeConnectError(error)
  }
}

const connect: CommandHandler = async ({ flags, client, cwd }) => {
  const id = getRequiredStringFlag(flags, 'id')
  const agent = getRequiredStringFlag(flags, 'agent')
  const given = {
    workspace: getPresentNonBlankStringFlag(flags, 'workspace'),
    outside: flags.get('outside-workspace') === true
  }
  let initial = true
  try {
    const resolve = () => {
      // After an Orca restart, resolve against this profile again, ignoring ambient remote selectors.
      const current =
        initial || client.isRemote
          ? client
          : new RuntimeClient(client.userDataPath, undefined, null, null)
      initial = false
      return readConnection(current, { id, agent, cwd, given })
    }
    const first = await resolve()
    if (first.on && first.onDemand) {
      const { runOnDemandBridge } = await import('./mcp-on-demand.js')
      const acpApproval =
        agent === 'antigravity' && process.env[ORCA_ACP_DIRECT_MCP_AGENT_ENV] === agent
      process.exitCode = await runOnDemandBridge(first, resolve, cwd, acpApproval)
      return
    }
    process.exitCode = await bridgeMcpServer(
      first,
      resolve,
      readOrcaCliVersion() ?? '0.0.0',
      runMcpCommandBridge,
      cwd,
      { normalizeForAntigravity: agent === 'antigravity' }
    )
  } catch (error) {
    // Orca isn't running (or can't be reached): the agent shows this server as failed to start.
    const reason = errorMessage(error)
    process.stderr.write(`orca mcp connect: ${reason}\n`)
    process.exitCode = 1
  }
}

export const MCP_HANDLERS: Record<string, CommandHandler> = { 'mcp connect': connect }
