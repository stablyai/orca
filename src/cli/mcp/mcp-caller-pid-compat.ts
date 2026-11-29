import type { McpServerConnection } from '../../shared/mcp-servers/mcp-servers'
import { RuntimeRpcFailureError } from '../runtime/connection/types'

export type McpConnectRpcCaller = {
  call(
    method: 'mcpServers.connect',
    params: Record<string, unknown>
  ): Promise<{ result: McpServerConnection }>
}

/** Older Orca hosts validate `mcpServers.connect` strictly and reject `callerPid` with `invalid_argument`. */
export function isUnsupportedCallerPidRpcError(error: unknown): boolean {
  return (
    error instanceof RuntimeRpcFailureError &&
    (error.code === 'invalid_argument' || error.code === 'invalid_params') &&
    error.message.includes('callerPid')
  )
}

export async function callMcpConnectWithCallerPidCompat(
  client: McpConnectRpcCaller,
  baseParams: {
    id: string
    agent: string
    workspaceId: string | null
    cwd: string
    botToken?: string
    callerSessionId?: string
  },
  callerPid: number | undefined
): Promise<{ result: McpServerConnection }> {
  return client
    .call('mcpServers.connect', {
      ...baseParams,
      ...(callerPid !== undefined ? { callerPid } : {})
    })
    .catch(async (error: unknown) => {
      if (callerPid !== undefined && isUnsupportedCallerPidRpcError(error)) {
        return client.call('mcpServers.connect', baseParams)
      }
      throw error
    })
}
