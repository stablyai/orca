import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentSessionMcpAppCallToolResult,
  AgentSessionMcpAppDocumentResult,
  AgentSessionMcpAppRequestResult
} from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'
import type {
  McpAppSnapshot,
  McpAppToolResult
} from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'

export type McpAppRow = {
  target: RuntimeClientTarget
  sessionId: string
  itemId: string
  appKey: string
  version?: string
}

// Snapshots run to megabytes; keep the few a reader scrolls back and forth between.
const KEPT_DOCUMENTS = 8
const keptDocuments = new Map<string, { appKey: string; read: Promise<McpAppSnapshot | null> }>()

const rowKey = ({ target, sessionId, itemId }: McpAppRow): string =>
  `${target.kind === 'environment' ? target.environmentId : 'local'}\u0000${sessionId}\u0000${itemId}`

/** Null when the host has no snapshot for this row; only a snapshot is kept, so a failed or
 *  missing read is asked again. */
export function readMcpAppDocument(row: McpAppRow): Promise<McpAppSnapshot | null> {
  const key = rowKey(row)
  const kept = keptDocuments.get(key)
  keptDocuments.delete(key)
  if (kept && kept.appKey === row.appKey) {
    keptDocuments.set(key, kept)
    return kept.read
  }
  const read = callStructuredAgentSession<AgentSessionMcpAppDocumentResult>(
    row.target,
    'agentSession.mcpAppDocument',
    { sessionId: row.sessionId, itemId: row.itemId }
  ).then((answer) =>
    answer.ok && (!row.version || !answer.version || answer.version === row.version)
      ? answer.snapshot
      : null
  )
  keptDocuments.set(key, { appKey: row.appKey, read })
  const forget = () => keptDocuments.get(key)?.read === read && keptDocuments.delete(key)
  read.then((snapshot) => snapshot ?? forget(), forget)
  while (keptDocuments.size > KEPT_DOCUMENTS) {
    const oldest = keptDocuments.keys().next().value
    if (oldest === undefined) {
      break
    }
    keptDocuments.delete(oldest)
  }
  return read
}

async function request<T>(
  row: McpAppRow,
  method: RpcMethodName,
  params: Record<string, unknown>
): Promise<T> {
  const answer = await callStructuredAgentSession<AgentSessionMcpAppRequestResult<T>>(
    row.target,
    method,
    { sessionId: row.sessionId, itemId: row.itemId, ...params }
  )
  if (!answer.ok) {
    throw new Error(answer.message)
  }
  return answer.value
}

/** `confirm` asks the person about a call the agent would run unasked; a refusal declines it. */
export async function callMcpAppTool(
  row: McpAppRow,
  name: string,
  args: Record<string, unknown>,
  confirm: (tool: string) => Promise<boolean>
): Promise<McpAppToolResult> {
  const call = (approvedTool?: string, confirmationId?: string) =>
    callStructuredAgentSession<AgentSessionMcpAppCallToolResult>(
      row.target,
      'agentSession.mcpAppCallTool',
      {
        sessionId: row.sessionId,
        itemId: row.itemId,
        name: approvedTool ?? name,
        arguments: args,
        ...(approvedTool !== undefined ? { confirmed: true } : {}),
        ...(confirmationId ? { confirmationId } : {})
      }
    )
  let answer = await call()
  if (!answer.ok && 'confirm' in answer) {
    const { tool, confirmationId } = answer.confirm
    const alias = row.target.kind === 'local' && tool !== name
    if (alias && !confirmationId) {
      throw new Error('This tool confirmation expired. Repeat the action to confirm again.')
    }
    if (!(await confirm(tool))) {
      throw new Error('Declined by the user.')
    }
    answer = alias ? await call(name, confirmationId) : await call(tool)
  }
  if (!answer.ok) {
    throw new Error(answer.message)
  }
  return answer.value
}

export function readMcpAppResource(row: McpAppRow, uri: string): Promise<unknown> {
  return request(row, 'agentSession.mcpAppReadResource', { uri })
}

export function setMcpAppModelContext(
  row: McpAppRow,
  context: { content?: unknown[]; structuredContent?: Record<string, unknown> }
): Promise<void> {
  return request<null>(row, 'agentSession.mcpAppSetModelContext', context).then(() => {})
}
