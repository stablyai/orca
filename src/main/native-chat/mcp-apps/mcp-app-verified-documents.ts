import { readFile } from 'node:fs/promises'
import { getAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'
import { createHash } from 'node:crypto'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import type {
  AgentJournalMcpApp,
  McpAppSnapshot
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { AgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store'

export type ResourceRow = { sessionId: string; itemId: string; legacyRow?: string }
// Only a verified document can outlive a missing result file. Never retain the inputs or result.
const verifiedDocuments = new WeakMap<AgentSessionAttachmentStore, BoundedMap<string, string>>()
function documentKey(row: ResourceRow, app: AgentJournalMcpApp) {
  return JSON.stringify([
    row.sessionId,
    row.itemId,
    row.legacyRow,
    app.viewId,
    app.revision,
    app.server,
    app.tool,
    app.resourceUri,
    app.documentPath,
    app.snapshotPath
  ])
}

export function hasVerifiedDocument(
  store: AgentSessionAttachmentStore,
  row: ResourceRow,
  app: AgentJournalMcpApp,
  html?: string
) {
  const digest = verifiedDocuments.get(store)?.get(documentKey(row, app))
  return digest !== undefined && (html === undefined || digest === documentDigest(html))
}

function documentDigest(html: string) {
  return createHash('sha256').update(html).digest('hex')
}

export function recordDocumentResult(
  store: AgentSessionAttachmentStore,
  row: ResourceRow,
  app: AgentJournalMcpApp,
  html: string | false
) {
  const key = documentKey(row, app)
  if (html === false) {
    verifiedDocuments.get(store)?.delete(key)
    return
  }
  const verified =
    verifiedDocuments.get(store) ?? new BoundedMap<string, string>({ maxEntries: 256 })
  verified.set(key, documentDigest(html))
  verifiedDocuments.set(store, verified)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function successfulCall(call: unknown): boolean {
  if (!isRecord(call) || call.cancelled || call.unavailable || call.preview) {
    return false
  }
  const { result } = call
  return (
    isRecord(result) &&
    Array.isArray(result.content) &&
    (result.isError === undefined || result.isError === false)
  )
}

export const unavailable = {
  isError: true,
  content: [
    { type: 'text', text: 'The tool result is unavailable. Check the transcript before retrying.' }
  ]
}

export async function reopenVerifiedDocument(
  store: AgentSessionAttachmentStore,
  row: ResourceRow,
  app: AgentJournalMcpApp
): Promise<McpAppSnapshot | null> {
  if (app.previewState || app.cancelled || !hasVerifiedDocument(store, row, app)) {
    return null
  }
  const html = await readFile(app.documentPath, 'utf8').catch(() => null)
  if (
    html === null ||
    store !== getAgentSessionAttachmentStore() ||
    !hasVerifiedDocument(store, row, app, html)
  ) {
    return null
  }
  return { html, input: null, result: unavailable, unavailable: true }
}
