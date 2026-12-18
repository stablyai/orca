import { readFile } from 'node:fs/promises'
import { getAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'
import { createHash } from 'node:crypto'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import {
  readMcpAppCsp,
  type AgentJournalMcpApp,
  type McpAppSnapshot
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { AgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store'

export type ResourceRow = { sessionId: string; itemId: string; legacyRow?: string }
// Only a verified document can outlive a missing result file. Never retain the inputs or result.
type VerifiedDocument = { digest: string; csp?: McpAppSnapshot['csp'] }
const verifiedDocuments = new WeakMap<
  AgentSessionAttachmentStore,
  BoundedMap<string, VerifiedDocument>
>()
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
  app: AgentJournalMcpApp
) {
  return verifiedDocuments.get(store)?.has(documentKey(row, app)) ?? false
}

function documentDigest(html: string) {
  return createHash('sha256').update(html).digest('hex')
}

export function recordDocumentResult(
  store: AgentSessionAttachmentStore,
  row: ResourceRow,
  app: AgentJournalMcpApp,
  snapshot: Pick<McpAppSnapshot, 'html' | 'csp'> | false
) {
  const key = documentKey(row, app)
  if (snapshot === false) {
    verifiedDocuments.get(store)?.delete(key)
    return
  }
  const verified =
    verifiedDocuments.get(store) ?? new BoundedMap<string, VerifiedDocument>({ maxEntries: 256 })
  verified.set(key, { digest: documentDigest(snapshot.html), csp: readMcpAppCsp(snapshot.csp) })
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
  const verified = verifiedDocuments.get(store)?.get(documentKey(row, app))
  if (
    html === null ||
    store !== getAgentSessionAttachmentStore() ||
    !verified ||
    verified.digest !== documentDigest(html)
  ) {
    return null
  }
  return {
    html,
    csp: readMcpAppCsp(verified.csp),
    input: null,
    result: unavailable,
    unavailable: true
  }
}
