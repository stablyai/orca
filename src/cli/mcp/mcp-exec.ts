// `orca mcp exec <id>`: an agent terminal's command server whose saved environment stays with
// Orca. The running Orca on this computer hands over the command and its environment, and this
// process becomes the server (execve), or on Windows starts it and stays as its wrapper, so the
// values never sit in the agent's config, its command line or its own environment.
import { spawnProcess } from '@orca/process-host'
import type { McpServerConnection } from '../../shared/mcp-servers/mcp-servers'
import { encodeMcpEnvPairs } from '../../shared/mcp-servers/mcp-env-pairs'
import {
  readInjectedAgentSessionId,
  readInjectedBotToken
} from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { isAntigravityMcpAgent } from '../../shared/mcp/mcp-tool-schema-normalization'
import {
  McpCommandNotFoundError,
  prepareMcpCommandLaunch,
  runMcpCommandBridge
} from './mcp-command-launch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { mcpCallerWorkspace } from './mcp-caller-workspace'

type CommandServer = { command: string; args: string[]; env: Record<string, string> }

function resolveLaunch(server: CommandServer, cwd: string) {
  try {
    return prepareMcpCommandLaunch(server, cwd)
  } catch (error) {
    if (error instanceof McpCommandNotFoundError) {
      throw new RuntimeClientError('not_found', error.message)
    }
    throw error
  }
}

/** Runs the server as a child and passes its exit on, for a platform with no execve. */
function runAsWrapper(
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string
): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawnProcess({
      // Node finds `npx` only as `npx.cmd`; the resolved path lets process-host run it through cmd.
      program,
      args,
      env,
      cwd,
      stdio: 'inherit'
    })
    const stop = (): void => {
      child.kill()
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    child.once('error', fail)
    child.once('exit', (code, signal) => {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
      process.exitCode = code ?? (signal ? 1 : 0)
      done()
    })
  })
}

/** The command server `flags` name, as this Orca starts it for that agent and workspace. */
async function commandServer({ flags, client, cwd }: HandlerContext): Promise<CommandServer> {
  const id = getRequiredStringFlag(flags, 'id')
  const agent = getRequiredStringFlag(flags, 'agent')
  const workspaceId = await mcpCallerWorkspace(client, cwd, {
    workspace: getOptionalStringFlag(flags, 'workspace'),
    outside: flags.get('outside-workspace') === true
  })
  if (workspaceId === undefined) {
    throw new RuntimeClientError(
      'mcp_server_off',
      'This folder is in more than one workspace, so Orca can’t tell whether the server is on here.'
    )
  }
  const botToken = readInjectedBotToken()
  const callerSessionId = readInjectedAgentSessionId()
  const { result } = await client.call<McpServerConnection>('mcpServers.connect', {
    id,
    agent,
    workspaceId,
    ...(botToken ? { botToken } : {}),
    ...(callerSessionId ? { callerSessionId } : {})
  })
  if (!result.on) {
    throw new RuntimeClientError('mcp_server_off', `This server is off for ${agent} here.`)
  }
  if ('url' in result) {
    throw new RuntimeClientError(
      'invalid_argument',
      'This server is reached by its URL, not started with a command.'
    )
  }
  return { command: result.command, args: result.args, env: result.env }
}

export const MCP_EXEC_HANDLERS: Record<string, CommandHandler> = {
  'mcp exec': async (ctx) => {
    const server = await commandServer(ctx)
    if (isAntigravityMcpAgent(getRequiredStringFlag(ctx.flags, 'agent'))) {
      process.exitCode = await runMcpCommandBridge(server, ctx.cwd, { normalizeToolSchemas: true })
      return
    }
    const launch = resolveLaunch(server, ctx.cwd)
    if (process.platform !== 'win32' && typeof process.execve === 'function') {
      // The agent talks to the server over this process's stdio, which the exec keeps.
      process.execve(launch.program, [server.command, ...launch.args], launch.env)
    }
    await runAsWrapper(launch.program, launch.args, launch.env, ctx.cwd)
  },
  // For a WSL guest's wrapper (mcp-env-pairs.ts), which reads it from a pipe over interop. The TTY
  // check only keeps a person at a Windows console from printing the values by mistake; it guards
  // nothing (any caller this Orca accepts can read them through mcpServers.connect).
  'mcp env': async (ctx) => {
    if (process.stdout.isTTY) {
      throw new RuntimeClientError(
        'invalid_argument',
        'orca mcp env prints saved values; Orca runs it for a WSL terminal’s server, not a person.'
      )
    }
    const { env } = await commandServer(ctx)
    await new Promise<void>((done, fail) => {
      process.stdout.write(encodeMcpEnvPairs(env), (error) => (error ? fail(error) : done()))
    })
  }
}
