import type { AfterMcpAppDelivery } from '../../../../../shared/native-chat/mcp-apps/mcp-app-host-types'
import { readMcpAppPages } from '../../../../../shared/native-chat/mcp-apps/mcp-app-document-pages'
import {
  verifyLegacyRow,
  rowAccess,
  rowParams,
  McpAppHostUpgradeRequired,
  type McpAppRow
} from './mcp-app-row'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { pairingChanged, pairingRevision, requirePairing, pairingOptions } from './mcp-app-pairing'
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

export { McpAppHostUpgradeRequired, type McpAppRow } from './mcp-app-row'

// Snapshots run to megabytes; keep the few a reader scrolls back and forth between.
const KEPT_DOCUMENTS = 8
const keptDocuments = new Map<string, Promise<McpAppSnapshot | null>>()

const rowKey = (row: McpAppRow): string =>
  JSON.stringify([
    row.target,
    rowParams(row),
    row.legacyRow,
    row.revision,
    row.pairing?.scope,
    pairingRevision(row)
  ])

/** Null when the host has no snapshot for this row; only a snapshot is kept, so a failed or
 *  missing read is asked again. */
export function readMcpAppDocument(row: McpAppRow): Promise<McpAppSnapshot | null> {
  if (pairingChanged(row)) {
    return Promise.resolve(null)
  }
  if (!row.viewId && !row.legacyRow) {
    return Promise.reject(new McpAppHostUpgradeRequired())
  }
  const key = rowKey(row)
  const kept = keptDocuments.get(key)
  if (kept) {
    keptDocuments.delete(key)
    keptDocuments.set(key, kept)
    return kept
  }
  const read = rowAccess(row, 'document').then(async ({ params, options, supported }) => {
    // A failed capability probe does not invalidate a directly verified document.
    const legacy =
      row.legacyRow && !supported
        ? await verifyLegacyRow(row, options()).catch(() => undefined)
        : undefined
    return readMcpAppPages(row.revision, async (page) => {
      const answer = await callStructuredAgentSession<AgentSessionMcpAppDocumentResult>(
        row.target,
        'agentSession.mcpAppDocument',
        { ...params, ...page },
        options()
      )
      if (pairingChanged(row)) {
        throw new Error('The app host has changed.')
      }
      if (!answer.ok) {
        return answer
      }
      if (!row.viewId && !answer.legacyRow) {
        if (!legacy) {
          throw new McpAppHostUpgradeRequired()
        }
        if (legacy !== (await verifyLegacyRow(row, options())) || pairingChanged(row)) {
          throw new Error('The app row has changed.')
        }
      } else if (answer.legacyRow !== row.legacyRow) {
        return { ok: false, reason: 'not-an-app' } as const
      }
      if (row.legacyRow && (!supported || !answer.legacyRow)) {
        forget()
        return { ...answer, snapshot: { ...answer.snapshot, requiresHostUpgrade: true } }
      }
      return row.viewId
        ? answer
        : { ...answer, snapshot: { ...answer.snapshot, toolsDisabled: true } }
    })
  })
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
  if (pairingChanged(row)) {
    return undefined
  }
  const reply = await callStructuredAgentSession<AgentSessionMcpAppDocumentResult>(
    row.target,
    'agentSession.mcpAppDocument',
    { ...rowParams(row), revision: row.revision, checkPreview: true },
    pairingOptions(row)
  )
  return reply.ok && !pairingChanged(row) ? reply.snapshot : undefined
}

async function request<T>(
  row: McpAppRow,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal
): Promise<T> {
  const access = await rowAccess(row)
  signal?.throwIfAborted()
  const answer = await callStructuredAgentSession<AgentSessionMcpAppRequestResult<T>>(
    row.target,
    method,
    { ...access.params, ...params },
    access.options(signal)
  )
  requirePairing(row)
  if (!answer.ok) {
    throw new Error(answer.message)
  }
  return answer.value
}

const pendingAcks = new WeakMap<McpAppRow, Promise<unknown>>()

/** Ask before dispatch or clearing a receipt. Refusing either leaves the tool unsent. */
export async function callMcpAppTool(
  row: McpAppRow,
  name: string,
  args: Record<string, unknown>,
  confirmTool: (tool: string, checkOutcome?: 'unknown' | 'not-dispatched') => Promise<boolean>,
  afterDelivery: AfterMcpAppDelivery,
  signal: AbortSignal
): Promise<McpAppToolResult> {
  await pendingAcks.get(row)
  const access = await rowAccess(row, 'tool')
  const call = (confirmed?: true) => {
    signal.throwIfAborted()
    return callStructuredAgentSession<AgentSessionMcpAppCallToolResult>(
      row.target,
      'agentSession.mcpAppCallTool',
      {
        ...access.params,
        name,
        arguments: args,
        ...(access.supported && { acknowledgesDelivery: true }),
        ...(confirmed ? { confirmed } : {})
      },
      access.options(signal)
    )
  }
  let answer = await call()
  requirePairing(row)
  signal.throwIfAborted()
  if (!answer.ok && 'confirm' in answer) {
    if (!(await confirmTool(answer.confirm.tool))) {
      throw new Error('Declined by the user.')
    }
    answer = await call(true)
    requirePairing(row)
    signal.throwIfAborted()
  }
  if (!answer.ok && 'unknownOutcome' in answer && answer.receipt) {
    const outcome = answer.notDispatched ? 'not-dispatched' : 'unknown'
    if (await confirmTool(answer.previousTool ?? '', outcome)) {
      signal.throwIfAborted()
      await request(row, 'agentSession.mcpAppCallTool', { acknowledge: answer.receipt }, signal)
      if (answer.notDispatched) {
        throw new Error('The tool was not sent. Its receipt has been cleared.')
      }
    }
    // Checking a previous outcome never authorizes a new call.
    throw new Error(answer.message)
  }
  if (!answer.ok) {
    throw new Error(answer.message)
  }
  const { receipt } = answer
  if (receipt) {
    afterDelivery((received) => {
      if (received) {
        // A lost acknowledgement leaves the host warning in place for the next attempt.
        pendingAcks.set(
          row,
          request(row, 'agentSession.mcpAppCallTool', { acknowledge: receipt }).catch(() => {})
        )
      }
    })
  }
  return answer.value
}

export function readMcpAppResource(
  row: McpAppRow,
  uri: string,
  signal?: AbortSignal
): Promise<unknown> {
  return request(row, 'agentSession.mcpAppReadResource', { uri }, signal)
}

type AppContext = { content?: unknown[]; structuredContent?: Record<string, unknown> }

async function contextRequest(
  row: McpAppRow,
  params: AppContext | { inspect: true } | { removeIf: string }
): Promise<McpAppContextInspection | 'unsupported'> {
  const inspection = 'inspect' in params || 'removeIf' in params
  const access = await rowAccess(row, inspection ? 'inspect' : 'app')
  if (inspection && !access.supported) {
    return 'unsupported'
  }
  const answer = await callStructuredAgentSession<
    AgentSessionMcpAppRequestResult<McpAppContextInspection>
  >(
    row.target,
    'agentSession.mcpAppSetModelContext',
    { ...access.params, ...params },
    access.options()
  )
  requirePairing(row)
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
