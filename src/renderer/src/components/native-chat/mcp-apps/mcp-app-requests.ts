import type { RpcSendParams, RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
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
  const read = callStructuredAgentSession(row.target, 'agentSession.mcpAppDocument', {
    sessionId: row.sessionId,
    itemId: row.itemId
  }).then((answer) =>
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

/** Without the row's own ids. The host checks an app's `content` blocks. */
type McpAppRequestParams = {
  'agentSession.mcpAppReadResource': Omit<
    RpcSendParams<'agentSession.mcpAppReadResource'>,
    'sessionId' | 'itemId'
  >
  'agentSession.mcpAppSetModelContext': Omit<
    RpcSendParamsExcept<'agentSession.mcpAppSetModelContext', 'content'>,
    'sessionId' | 'itemId'
  >
}

async function request<Method extends keyof McpAppRequestParams>(
  row: McpAppRow,
  method: Method,
  params: McpAppRequestParams[Method]
): Promise<Extract<RpcResultByMethod[Method], { ok: true }>['value']> {
  const answer = await callStructuredAgentSession<RpcResultByMethod[Method]>(row.target, method, {
    sessionId: row.sessionId,
    itemId: row.itemId,
    ...params
  })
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
  const call = (confirmed?: RpcSendParams<'agentSession.mcpAppCallTool'>['confirmed']) =>
    callStructuredAgentSession(row.target, 'agentSession.mcpAppCallTool', {
      sessionId: row.sessionId,
      itemId: row.itemId,
      name,
      arguments: args,
      ...(confirmed ? { confirmed } : {})
    })
  let answer = await call()
  if (!answer.ok && 'confirm' in answer) {
    const { tool, target } = answer.confirm
    if (tool !== name && !target) {
      throw new Error(answer.message)
    }
    if (!(await confirm(tool))) {
      throw new Error('Declined by the user.')
    }
    answer = await call(target ? { target } : true)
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
  context: McpAppRequestParams['agentSession.mcpAppSetModelContext']
): Promise<void> {
  return request(row, 'agentSession.mcpAppSetModelContext', context).then(() => {})
}
