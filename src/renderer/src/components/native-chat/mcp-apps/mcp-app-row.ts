import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { mcpAppLegacyRow } from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { ensureLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  MCP_APP_CONTEXT_INSPECTION_CAPABILITY,
  MCP_APP_RECEIPT_CAPABILITY,
  MCP_APP_ROW_CAPABILITY
} from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { pairingChanged, pairingRevision, type captureMcpAppPairing } from './mcp-app-pairing'

export type McpAppRow = {
  pairing: ReturnType<typeof captureMcpAppPairing>
  target: RuntimeClientTarget
  sessionId: string
  itemId: string
  legacyRow?: string
  viewId?: string
  revision?: string
  tabId?: string
}

// Older hosts expose the row generation through item detail, outside the document reply.
export async function verifyLegacyRow(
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

export function rowParams(row: McpAppRow) {
  return {
    sessionId: row.sessionId,
    itemId: row.itemId,
    ...(row.viewId ? { viewId: row.viewId } : {})
  }
}

// Older hosts reject unknown fields. Only opt in to delivery acknowledgements on hosts that accept them.
export async function rowAccess(
  row: McpAppRow,
  operation: 'document' | 'app' | 'inspect' | 'tool' | 'receipt' = 'app'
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
  const receipt = operation === 'receipt'
  const strict = operation === 'inspect' || operation === 'tool' || receipt
  const base = rowParams(row)
  const tool = operation === 'tool'
  if (!strict && row.viewId && !row.legacyRow) {
    return { params: base, options, supported: false }
  }
  if (
    (!strict && !row.legacyRow) ||
    (tool && !row.viewId) ||
    (receipt && !row.viewId && !row.legacyRow)
  ) {
    throw new McpAppHostUpgradeRequired()
  }
  const id = row.target.kind === 'environment' ? row.target.environmentId.trim() : undefined
  const capability =
    tool || receipt
      ? MCP_APP_RECEIPT_CAPABILITY
      : operation === 'inspect'
        ? MCP_APP_CONTEXT_INSPECTION_CAPABILITY
        : MCP_APP_ROW_CAPABILITY
  try {
    const proof = id === undefined ? null : await runtimeEnvironmentCapabilityProof(id, capability)
    const supported = proof
      ? proof.supported
      : (await ensureLocalRuntimeCapabilities())?.includes(capability)
    if ((operation === 'app' || receipt) && !supported) {
      throw new McpAppHostUpgradeRequired()
    }
    if (strict && supported === undefined) {
      throw new Error('App host capabilities unavailable.')
    }
    return {
      params: supported && row.legacyRow ? { ...base, legacyRow: row.legacyRow } : base,
      options: proof
        ? () => ({ ...options(), expectedEnvironmentRuntimeId: proof.runtimeId })
        : options,
      supported
    }
  } catch (error) {
    if (
      operation !== 'document' ||
      (id !== undefined && (revision === undefined || pairingChanged(row)))
    ) {
      throw error
    }
    return { params: base, options, supported: undefined }
  }
}

export class McpAppHostUpgradeRequired extends Error {}
