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
// Keep only two digests per viewed item for the lifetime of its chat, independent of CSP eviction.
type Proof = { identity: string; digest: string }
const proofs = new WeakMap<AgentSessionAttachmentStore, Map<string, Map<string, Proof>>>()

export function forgetMcpAppProofs(sessionId: string) {
  const store = getAgentSessionAttachmentStore()
  if (store) {
    proofs.get(store)?.delete(sessionId)
  }
}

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

export async function hasVerifiedDocument(
  store: AgentSessionAttachmentStore,
  row: ResourceRow,
  app: AgentJournalMcpApp,
  operation: 'resource' | 'action'
) {
  const lookup = () => proofs.get(store)?.get(row.sessionId)?.get(row.itemId)
  const proof = lookup()
  if (
    !proof ||
    store !== getAgentSessionAttachmentStore() ||
    proof.identity !== documentDigest(documentKey(row, app))
  ) {
    return false
  }
  if (operation === 'resource') {
    return true
  }
  // Mutations also require the exact original document, still present on this host.
  const html = await readFile(app.documentPath, 'utf8').catch(() => null)
  return (
    html !== null &&
    documentDigest(html) === proof.digest &&
    getAgentSessionAttachmentStore() === store &&
    lookup() === proof
  )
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
  const identity = documentDigest(key)
  const sessions = proofs.get(store) ?? new Map<string, Map<string, Proof>>()
  const items = sessions.get(row.sessionId) ?? new Map<string, Proof>()
  if (snapshot === false) {
    if (items.get(row.itemId)?.identity === identity) {
      items.delete(row.itemId)
    }
    verifiedDocuments.get(store)?.delete(key)
    return
  }
  const digest = documentDigest(snapshot.html)
  items.set(row.itemId, { identity, digest })
  sessions.set(row.sessionId, items)
  proofs.set(store, sessions)
  const verified =
    verifiedDocuments.get(store) ?? new BoundedMap<string, VerifiedDocument>({ maxEntries: 256 })
  verified.set(key, { digest, csp: readMcpAppCsp(snapshot.csp) })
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
  if (
    app.previewState ||
    app.cancelled ||
    !(await hasVerifiedDocument(store, row, app, 'resource'))
  ) {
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
    unavailable: true,
    verifiedResources: true
  }
}
