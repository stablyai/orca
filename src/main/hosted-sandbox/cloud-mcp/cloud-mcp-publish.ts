// One of this computer's MCP servers (Settings › MCP servers, the local host) as an Orca Cloud server. The
// address or command always goes; saved header values only when the person agreed to send them, since they
// leave this computer. A server Orca signs in to goes as its address only: a sign-in never moves, so Orca
// Cloud signs in to it itself (Settings › Orca Cloud › MCP servers, Sign in).
// A command server's environment values never go: its variable names do, for the project to supply.
import type { BotToolServer } from '../../../shared/bot-tools'
import type { OrcaCloudMcpPublish } from '../../../shared/hosted-sandbox/cloud-mcp-server-api'
import {
  CLOUD_MCP_HEADER_NAME,
  CLOUD_MCP_SERVER_NAME,
  type CloudMcpServerCreateInput
} from '../../../shared/hosted-sandbox/cloud-mcp-server-wire'
import { HostedEnvironmentRequestError } from '../environments/hosted-environment-http'

/** What publishing needs from the local entry: its stored server and, read only if allowed, its values. */
export type LocalMcpServer = {
  server: BotToolServer
  agentsOff: string[]
  /** True when Orca holds a sign-in for it (not headers). */
  signedIn: boolean
  /** Its saved header values; called only after the person agreed to send them. */
  savedHeaders: () => Record<string, string>
}

function refuse(reason: string): never {
  throw new HostedEnvironmentRequestError('invalid_request', reason, reason)
}

export function cloudMcpCreateInput(
  local: LocalMcpServer,
  to: OrcaCloudMcpPublish
): CloudMcpServerCreateInput {
  const { server } = local
  if (!CLOUD_MCP_SERVER_NAME.test(server.name)) {
    refuse('invalid_name')
  }
  const base = {
    name: server.name,
    owner: to.owner,
    projectId: to.projectId,
    ...(local.agentsOff.length ? { agentsOff: local.agentsOff } : {})
  }
  if (!('url' in server)) {
    const envNames = Object.keys(server.env ?? {})
    return {
      ...base,
      transport: 'command',
      command: server.command,
      args: server.args,
      ...(envNames.length ? { envNames } : {})
    }
  }
  if (local.signedIn) {
    return { ...base, transport: 'http', url: server.url }
  }
  const hasValues = Boolean(server.credential) || Object.keys(server.headers ?? {}).length > 0
  if (hasValues && !to.sendValues) {
    refuse('values_not_sent')
  }
  const headers = hasValues ? local.savedHeaders() : {}
  if (Object.keys(headers).some((name) => !CLOUD_MCP_HEADER_NAME.test(name))) {
    refuse('invalid_header')
  }
  return {
    ...base,
    transport: 'http',
    url: server.url,
    ...(Object.keys(headers).length ? { headers } : {})
  }
}
