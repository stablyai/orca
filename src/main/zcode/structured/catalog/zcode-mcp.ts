import {
  agentSessionMcpFailureMessage,
  type AgentSessionMcpOperation,
  type AgentSessionMcpResult,
  type AgentSessionMcpServer,
  type AgentSessionMcpServerStatus
} from '#shared/agent-session/options/protocol/agent-session-mcp'
import type { ZcodeSessionMcpServer } from '../../../bots/tools/bot-tools-zcode'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'

function mapMcpStatus(raw: string | undefined): AgentSessionMcpServerStatus {
  switch (raw ?? '') {
    case 'connected':
    case 'ready':
    case 'running':
      return 'connected'
    case 'failed':
    case 'error':
      return 'failed'
    case 'disabled':
    case 'stopped':
      return 'disabled'
    case 'needs-auth':
    case 'unauthorized':
      return 'needs-auth'
    default:
      return 'pending'
  }
}

export async function manageZcodeMcp(
  connection: Pick<ZcodeAppServerConnection, 'request'>,
  workspacePath: string,
  operation: AgentSessionMcpOperation,
  mcpServers: readonly ZcodeSessionMcpServer[] = []
): Promise<AgentSessionMcpResult> {
  if (operation.action !== 'status') {
    return { status: 'unsupported' }
  }
  try {
    const result = await connection.request<unknown>(
      'mcp/list',
      {
        workspace: {
          workspaceKey: `local:${workspacePath}`,
          workspacePath
        },
        mode: 'status',
        ...(mcpServers.length > 0 ? { mcpServers } : {})
      },
      { timeoutMs: 10_000 }
    )
    const rec = asRecord(result)
    const statusesMap = asRecord(rec?.statuses)
    const servers: AgentSessionMcpServer[] = []
    if (statusesMap) {
      for (const [name, rawEntry] of Object.entries(statusesMap)) {
        const entry = asRecord(rawEntry)
        if (!name || !entry) {
          continue
        }
        const status = mapMcpStatus(readString(entry.status))
        const toolCount =
          typeof entry.toolCount === 'number'
            ? entry.toolCount
            : Array.isArray(entry.tools)
              ? entry.tools.length
              : null
        const sourceObj = asRecord(entry.source)
        servers.push({
          name,
          status,
          source: readString(sourceObj?.kind) ?? readString(entry.source) ?? null,
          toolCount,
          error: readString(entry.error) ?? null,
          canSignIn: false,
          canReconnect: false,
          canToggle: false
        })
      }
      return { status: 'ok', servers }
    }
    const rawServers = Array.isArray(rec?.servers)
      ? rec.servers
      : Array.isArray(result)
        ? result
        : []
    for (const item of rawServers) {
      const entry = asRecord(item)
      const name = readString(entry?.name) ?? readString(entry?.key)
      if (!name) {
        continue
      }
      const status = mapMcpStatus(readString(entry?.status))
      const rawTools = Array.isArray(entry?.tools) ? entry.tools : null
      servers.push({
        name,
        status,
        source: readString(entry?.source) ?? null,
        toolCount:
          typeof entry?.toolCount === 'number'
            ? entry.toolCount
            : rawTools
              ? rawTools.length
              : null,
        error: readString(entry?.error) ?? null,
        canSignIn: false,
        canReconnect: false,
        canToggle: false
      })
    }
    return { status: 'ok', servers }
  } catch (error) {
    return { status: 'failed', message: agentSessionMcpFailureMessage(error) }
  }
}
