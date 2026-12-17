import { readMcpAppPages } from '../../../../../shared/native-chat/mcp-apps/mcp-app-document-pages'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { ensureLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { MCP_APP_CONTEXT_INSPECTION_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  McpAppContextInspection,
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
  legacyRow?: string
  viewId?: string
  revision?: string
  tabId?: string
}

// Snapshots run to megabytes; keep the few a reader scrolls back and forth between.
const KEPT_DOCUMENTS = 8
const keptDocuments = new Map<string, Promise<McpAppSnapshot | null>>()

function rowParams(row: McpAppRow) {
  return {
    sessionId: row.sessionId,
    itemId: row.itemId,
    ...(row.viewId ? { viewId: row.viewId } : {})
  }
}

const rowKey = (row: McpAppRow): string =>
  JSON.stringify([row.target, rowParams(row), row.legacyRow, row.revision])

/** Null when the host has no snapshot for this row; only a snapshot is kept, so a failed or
 *  missing read is asked again. */
export function readMcpAppDocument(row: McpAppRow): Promise<McpAppSnapshot | null> {
  const key = rowKey(row)
  const kept = keptDocuments.get(key)
  if (kept) {
    keptDocuments.delete(key)
    keptDocuments.set(key, kept)
    return kept
  }
  const read = readMcpAppPages(row.revision, (page) =>
    callStructuredAgentSession<AgentSessionMcpAppDocumentResult>(
      row.target,
      'agentSession.mcpAppDocument',
      { ...rowParams(row), ...page }
    )
  )
  keptDocuments.set(key, read)
  const forget = () => keptDocuments.get(key) === read && keptDocuments.delete(key)
  read.then((snapshot) => {
    if (!snapshot || snapshot.preview || snapshot.unavailable) {
      forget()
    }
  }, forget)
  while (keptDocuments.size > KEPT_DOCUMENTS) {
    const oldest = keptDocuments.keys().next().value
    if (oldest === undefined) {
      break
    }
    keptDocuments.delete(oldest)
  }
  return read
}

export async function checkMcpAppPreview(row: McpAppRow) {
  const reply = await callStructuredAgentSession<AgentSessionMcpAppDocumentResult>(
    row.target,
    'agentSession.mcpAppDocument',
    { ...rowParams(row), revision: row.revision, checkPreview: true }
  )
  return reply.ok ? reply.snapshot : undefined
}

async function request<T>(
  row: McpAppRow,
  method: string,
  params: Record<string, unknown>
): Promise<T> {
  const answer = await callStructuredAgentSession<AgentSessionMcpAppRequestResult<T>>(
    row.target,
    method,
    { ...rowParams(row), ...params }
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
  confirm: (tool: string, checkOutcome?: boolean) => Promise<boolean>
): Promise<McpAppToolResult> {
  const call = (confirmed?: true) =>
    callStructuredAgentSession<AgentSessionMcpAppCallToolResult>(
      row.target,
      'agentSession.mcpAppCallTool',
      {
        ...rowParams(row),
        name,
        arguments: args,
        ...(confirmed ? { confirmed } : {})
      }
    )
  let answer = await call()
  if (!answer.ok && 'confirm' in answer) {
    if (!(await confirm(answer.confirm.tool))) {
      throw new Error('Declined by the user.')
    }
    answer = await call(true)
  }
  if (!answer.ok && 'unknownOutcome' in answer && answer.receipt) {
    if (await confirm(answer.previousTool ?? '', true)) {
      await request(row, 'agentSession.mcpAppCallTool', { acknowledge: answer.receipt })
    }
    // Checking a previous outcome never authorizes a new call.
    throw new Error(answer.message)
  }
  if (!answer.ok) {
    throw new Error(answer.message)
  }
  return answer.value
}

export function readMcpAppResource(row: McpAppRow, uri: string): Promise<unknown> {
  return request(row, 'agentSession.mcpAppReadResource', { uri })
}

type AppContext = { content?: unknown[]; structuredContent?: Record<string, unknown> }

async function contextRequest(
  row: McpAppRow,
  params: AppContext | { inspect: true } | { removeIf: string }
): Promise<McpAppContextInspection | 'unsupported'> {
  const proof =
    row.target.kind === 'environment'
      ? await runtimeEnvironmentCapabilityProof(
          row.target.environmentId,
          MCP_APP_CONTEXT_INSPECTION_CAPABILITY
        )
      : null
  const supported = proof
    ? proof.supported
    : (await ensureLocalRuntimeCapabilities())?.includes(MCP_APP_CONTEXT_INSPECTION_CAPABILITY)
  if (supported === undefined) {
    throw new Error('App context capabilities unavailable.')
  }
  if (!supported && ('inspect' in params || 'removeIf' in params)) {
    return 'unsupported'
  }
  const answer = await callStructuredAgentSession<
    AgentSessionMcpAppRequestResult<McpAppContextInspection>
  >(
    row.target,
    'agentSession.mcpAppSetModelContext',
    {
      ...rowParams(row),
      ...params,
      ...(supported && row.legacyRow ? { legacyRow: row.legacyRow } : {})
    },
    proof
      ? {
          expectedEnvironmentRuntimeId: proof.runtimeId,
          expectedEnvironmentPairingRevision: proof.pairingRevision
        }
      : {}
  )
  if (!answer.ok) {
    throw new Error(answer.message)
  }
  return answer.value
}

export function inspectMcpAppContext(
  row: McpAppRow,
  removeIf?: string
): Promise<McpAppContextInspection | 'unsupported'> {
  return contextRequest(row, removeIf === undefined ? { inspect: true } : { removeIf })
}

export async function setMcpAppModelContext(row: McpAppRow, context: AppContext): Promise<void> {
  await contextRequest(row, {
    content: context.content,
    structuredContent: context.structuredContent
  })
}
