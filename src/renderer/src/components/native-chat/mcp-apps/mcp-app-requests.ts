import type { AfterMcpAppDelivery } from '../../../../../shared/native-chat/mcp-apps/mcp-app-host-types'
import { readMcpAppPages } from '../../../../../shared/native-chat/mcp-apps/mcp-app-document-pages'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { supportsStructuredAgentSessionItemDetail } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import {
  captureRuntimeEnvironmentRequestRevision,
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { ensureLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  MCP_APP_CONTEXT_INSPECTION_CAPABILITY,
  MCP_APP_RECEIPT_CAPABILITY,
  MCP_APP_ROW_CAPABILITY
} from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  McpAppContextInspection,
  AgentSessionMcpAppCallToolResult,
  AgentSessionMcpAppDocumentResult,
  AgentSessionMcpAppRequestResult
} from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'
import {
  mcpAppLegacyRow,
  type McpAppSnapshot,
  type McpAppToolResult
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

const rowPairings = new WeakMap<McpAppRow, number>()

function pairingRevision(row: McpAppRow) {
  if (row.target.kind !== 'environment') {
    return undefined
  }
  const id = row.target.environmentId.trim()
  const original = captureRuntimeEnvironmentRequestRevision(id, rowPairings.get(row))
  if (original !== undefined) {
    rowPairings.set(row, original)
  }
  return resolveContinuedRuntimeEnvironmentRevision(id, original)
}

function pairingChanged(row: McpAppRow) {
  if (row.target.kind !== 'environment') {
    return false
  }
  return pairingRevision(row) !== getRuntimeEnvironmentRevision(row.target.environmentId.trim())
}

// Older hosts reject unknown fields. Only opt in to delivery acknowledgements on hosts that accept them.
async function rowAccess(
  row: McpAppRow,
  operation: 'document' | 'app' | 'inspect' | 'tool' = 'app'
) {
  if (pairingChanged(row)) {
    throw new Error('The app host has changed.')
  }
  const revision = pairingRevision(row)
  // Recheck for every dispatch, including after confirmation and between pages.
  const options = () => {
    if (pairingChanged(row)) {
      throw new Error('The app host has changed.')
    }
    return { expectedEnvironmentPairingRevision: pairingRevision(row) }
  }
  const strict = operation === 'inspect' || operation === 'tool'
  const base = rowParams(row)
  const tool = operation === 'tool'
  if (operation === 'app' || (!strict && !row.legacyRow)) {
    return {
      params: { ...base, ...(row.legacyRow && { legacyRow: row.legacyRow }) },
      options,
      supported: false
    }
  }
  const id = row.target.kind === 'environment' ? row.target.environmentId.trim() : undefined
  const capability = tool
    ? MCP_APP_RECEIPT_CAPABILITY
    : operation === 'document'
      ? MCP_APP_ROW_CAPABILITY
      : MCP_APP_CONTEXT_INSPECTION_CAPABILITY
  try {
    const proof = id === undefined ? null : await runtimeEnvironmentCapabilityProof(id, capability)
    const supported = proof
      ? proof.supported
      : (await ensureLocalRuntimeCapabilities())?.includes(capability)
    if (strict && supported === undefined) {
      throw new Error('App host capabilities unavailable.')
    }
    const bound = supported || tool
    return {
      params: bound && row.legacyRow ? { ...base, legacyRow: row.legacyRow } : base,
      options: proof
        ? () => ({ ...options(), expectedEnvironmentRuntimeId: proof.runtimeId })
        : options,
      supported
    }
  } catch (error) {
    if (strict || (id !== undefined && (revision === undefined || pairingChanged(row)))) {
      throw error
    }
    return { params: base, options, supported: undefined }
  }
}

export class McpAppHostUpgradeRequired extends Error {}

// Older hosts expose the row generation through item detail, outside the document reply.
async function verifyLegacyRow(
  row: McpAppRow,
  options: Parameters<typeof callStructuredAgentSession>[3]
) {
  const { item } = await callStructuredAgentSession<{ item: AgentJournalRenderItem | null }>(
    row.target,
    'agentSession.item',
    { sessionId: row.sessionId, itemId: row.itemId },
    options
  )
  const app = item?.body.kind === 'tool-call' && !item.body.mcpAppView && item.body.mcpApp
  if (
    !item ||
    item.itemId !== row.itemId ||
    !app ||
    app.viewId ||
    mcpAppLegacyRow(item) !== row.legacyRow
  ) {
    throw new Error('The app row has changed.')
  }
  return JSON.stringify([app.server, app.tool, app.resourceUri, app.documentPath, app.snapshotPath])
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
  JSON.stringify([row.target, rowParams(row), row.legacyRow, row.revision, pairingRevision(row)])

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
    const legacy =
      row.legacyRow &&
      supported === false &&
      (await supportsStructuredAgentSessionItemDetail(row.target))
        ? await verifyLegacyRow(row, options())
        : undefined
    return readMcpAppPages(row.revision, async (page) => {
      const answer = await callStructuredAgentSession<AgentSessionMcpAppDocumentResult>(
        row.target,
        'agentSession.mcpAppDocument',
        { ...params, ...page },
        options()
      )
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
        forget()
        return answer
      }
      if (answer.legacyRow !== row.legacyRow) {
        return { ok: false, reason: 'not-an-app' } as const
      }
      return answer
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
  const reply = await callStructuredAgentSession<AgentSessionMcpAppDocumentResult>(
    row.target,
    'agentSession.mcpAppDocument',
    { ...rowParams(row), revision: row.revision, checkPreview: true },
    { expectedEnvironmentPairingRevision: pairingRevision(row) }
  )
  return reply.ok ? reply.snapshot : undefined
}

async function request<T>(
  row: McpAppRow,
  method: string,
  params: Record<string, unknown>
): Promise<T> {
  const access = await rowAccess(row)
  const answer = await callStructuredAgentSession<AgentSessionMcpAppRequestResult<T>>(
    row.target,
    method,
    { ...access.params, ...params },
    access.options()
  )
  if (!answer.ok) {
    throw new Error(answer.message)
  }
  return answer.value
}

const pendingAcks = new WeakMap<McpAppRow, Promise<unknown>>()

/** `confirm` asks the person about a call the agent would run unasked; a refusal declines it. */
export async function callMcpAppTool(
  row: McpAppRow,
  name: string,
  args: Record<string, unknown>,
  confirm: (tool: string, checkOutcome?: boolean) => Promise<boolean>,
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
      { ...access.options(), signal }
    )
  }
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

export function readMcpAppResource(row: McpAppRow, uri: string): Promise<unknown> {
  return request(row, 'agentSession.mcpAppReadResource', { uri })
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
