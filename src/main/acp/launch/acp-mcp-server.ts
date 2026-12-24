import { isAbsolute, resolve } from 'node:path'
import type { McpServer } from '../generated/acp-protocol.generated'

/** Reads on the agent's host; a missing or unreadable file contributes none. */
export type AcpOwnMcpServersLoader = (input: {
  cwd: string
  env: Readonly<Record<string, string>>
  version: string | null
}) => Promise<McpServer[]>
import { resolveExecutableCommandAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  isWindowsExtensionlessPath,
  pathEnvRelativeTo
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'

/** An MCP server as a bot or an agent's config file names it. */
export type AcpMcpServerSource =
  | {
      name: string
      url: string
      transport?: 'http' | 'sse'
      headers?: Readonly<Record<string, string>>
    }
  | {
      name: string
      command: string
      args: readonly string[]
      env?: Readonly<Record<string, string>>
    }

const pairs = (record: Readonly<Record<string, string>> | undefined) =>
  Object.entries(record ?? {}).map(([name, value]) => ({ name, value }))

export function acpMcpServer(server: AcpMcpServerSource): McpServer {
  return 'url' in server
    ? {
        type: server.transport ?? 'http',
        name: server.name,
        url: server.url,
        headers: pairs(server.headers)
      }
    : { name: server.name, command: server.command, args: [...server.args], env: pairs(server.env) }
}

export const isStdioMcpServer = (
  server: McpServer
): server is Extract<McpServer, { command: string }> => 'command' in server

/** For an agent that refuses a stdio `command` that is not an absolute path (ACP calls it a path):
 *  each command as the PATH its server gets finds it (the server's own env over the child's),
 *  then Orca's known CLI install dirs, with relative PATH entries and a relative command read from
 *  the session folder its servers start in, and `~/` from the child's home. One nothing finds is
 *  left out with a warning, so the chat still starts without that tool. */
export async function withAbsoluteMcpCommands(
  servers: readonly McpServer[],
  env: Readonly<Record<string, string>>,
  cwd: string
): Promise<McpServer[]> {
  const isPath = (name: string): boolean =>
    process.platform === 'win32' ? name.toLowerCase() === 'path' : name === 'PATH'
  const childPathEnv = pathEnvRelativeTo(
    Object.entries(env).find(([name]) => isPath(name))?.[1],
    cwd
  )
  const homePath = process.platform === 'win32' ? env.USERPROFILE : env.HOME
  const resolved = await Promise.all(
    servers.map(async (server) => {
      if (!isStdioMcpServer(server)) {
        return server
      }
      if (isAbsolute(server.command)) {
        if (!isWindowsExtensionlessPath(process.platform, server.command)) {
          return server
        }
        const target = resolve(cwd, server.command)
        const command = await resolveExecutableCommandAsync(target, { homePath })
        return command ? { ...server, command } : server
      }
      const relative = /[\\/]/.test(server.command) && !/^~[\\/]/.test(server.command)
      const target = relative ? resolve(cwd, server.command) : server.command
      const ownPath = server.env.find(({ name }) => isPath(name))?.value
      const pathEnv = ownPath === undefined ? childPathEnv : pathEnvRelativeTo(ownPath, cwd)
      const command = await resolveExecutableCommandAsync(target, { pathEnv, homePath })
      if (!command) {
        console.warn(
          `[acp] MCP server "${server.name}" left out: command not found`,
          server.command
        )
        return null
      }
      return { ...server, command }
    })
  )
  return resolved.filter((server) => server !== null)
}
