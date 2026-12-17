// An MCP App's document, tool call and result, kept in the chat's attachment store so it renders after its agent is gone.

import { BoundedMap } from '../../../shared/collections/bounded-map'
import { randomUUID } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  MCP_APP_MAX_SNAPSHOT_BYTES,
  MCP_APP_MAX_HTML_BYTES,
  MCP_APP_MIME_TYPE,
  readMcpAppCsp,
  readMcpAppPermissions,
  type AgentJournalMcpApp,
  type McpAppSnapshot,
  type McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { parseAgentSessionAttachmentStorePath } from '../agent-session-attachments/agent-session-attachment-references'
import { getAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'
import type { AgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store'
import { attachmentContentUploadId } from '../agent-session-attachments/agent-session-attachment-content-id'

export type McpAppCaptureTarget = {
  server: string
  tool: string
  resourceUri: string
  toolDefinition?: Record<string, unknown>
  input: unknown
  cancelled?: string
  result: McpAppToolResult | null
}

const SNAPSHOT_FILE = 'mcp-app'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The first app document among a `resources/read` reply's contents, bounded before decoding. */
export function readMcpAppDocument(
  reply: unknown,
  uri: string
): { html: string; meta: Record<string, unknown> } | null {
  const contents = isRecord(reply) && Array.isArray(reply.contents) ? reply.contents : []
  for (const content of contents) {
    if (!isRecord(content) || (content.uri !== undefined && content.uri !== uri)) {
      continue
    }
    const mimeType = typeof content.mimeType === 'string' ? content.mimeType : ''
    if (mimeType.replace(/\s+/g, '').toLowerCase() !== MCP_APP_MIME_TYPE) {
      continue
    }
    // UTF-8 is at least a string's length, and base64 decodes to three quarters of its own.
    const html =
      typeof content.text === 'string'
        ? content.text.length <= MCP_APP_MAX_HTML_BYTES
          ? content.text
          : null
        : typeof content.blob === 'string' &&
            content.blob.length <= Math.ceil(MCP_APP_MAX_HTML_BYTES / 3) * 4
          ? Buffer.from(content.blob, 'base64').toString('utf8')
          : null
    if (html === null || Buffer.byteLength(html) > MCP_APP_MAX_HTML_BYTES || html.trim() === '') {
      return null
    }
    const meta = isRecord(content._meta) && isRecord(content._meta.ui) ? content._meta.ui : {}
    return { html, meta }
  }
  return null
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

/** One copy of a document serves every call of its app, on any day, while a chat still claims it. */
async function storeMcpAppDocument(
  store: AgentSessionAttachmentStore,
  html: Buffer
): Promise<string> {
  const lasting = join(
    store.rootDir,
    attachmentContentUploadId(html, true),
    `${SNAPSHOT_FILE}.html`
  )
  if (!(await exists(dirname(lasting)))) {
    return store.storeContent(html, '.html', SNAPSHOT_FILE, true)
  }
  // An unclaimed folder may already be marked by the sweep; that day's own copy is safe instead.
  return (await exists(lasting)) && (await store.claimingSessions(lasting)).length > 0
    ? lasting
    : store.storeContent(html, '.html', SNAPSHOT_FILE)
}

/** Null when the server has no app document for it or the snapshot would not fit a reply. */
export async function captureMcpAppSnapshot(
  target: McpAppCaptureTarget,
  readResource: (server: string, uri: string) => Promise<unknown>
): Promise<AgentJournalMcpApp | null> {
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    return null
  }
  const document = readMcpAppDocument(
    await readResource(target.server, target.resourceUri),
    target.resourceUri
  )
  if (!document) {
    return null
  }
  const csp = readMcpAppCsp(document.meta.csp)
  const permissions = readMcpAppPermissions(document.meta.permissions)
  const call: Omit<McpAppSnapshot, 'html'> = {
    ...(csp ? { csp } : {}),
    ...(permissions ? { permissions } : {}),
    ...(target.toolDefinition ? { tool: target.toolDefinition } : {}),
    input: target.input,
    ...(target.cancelled ? { cancelled: target.cancelled } : {}),
    result: target.result
  }
  const html = Buffer.from(document.html, 'utf8')
  const encoded = encodeMcpAppCall(call)
  if (!encoded) {
    return null
  }
  const documentPath = await storeMcpAppDocument(store, html)
  const snapshotPath = store.storeContent(encoded.bytes, '.json', SNAPSHOT_FILE)
  await Promise.all([store.whenWritten(documentPath), store.whenWritten(snapshotPath)])
  // The store swallows a failed write; a row naming a missing file would never render.
  if (!(await exists(documentPath)) || !(await exists(snapshotPath))) {
    return null
  }
  return {
    viewId: randomUUID(),
    revision: randomUUID(),
    ...(encoded.cancelled ? { cancelled: true } : {}),
    server: target.server,
    tool: target.tool,
    resourceUri: target.resourceUri,
    snapshotPath,
    documentPath,
    ...(typeof document.meta.prefersBorder === 'boolean'
      ? { prefersBorder: document.meta.prefersBorder }
      : {})
  }
}

type ResourceRow = { sessionId: string; itemId: string; legacyRow?: string }
// Only a verified document can outlive a missing result file. Never retain the inputs or result.
const verifiedDocuments = new WeakMap<AgentSessionAttachmentStore, BoundedMap<string, true>>()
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

// Authorize from the host's persisted result, including captures made before view IDs.
export async function hasSuccessfulMcpAppResult(
  app: AgentJournalMcpApp,
  row?: ResourceRow,
  allowResourceRecovery = false
): Promise<boolean> {
  const store = getAgentSessionAttachmentStore()
  if (
    !store ||
    app.previewState ||
    app.cancelled ||
    parseAgentSessionAttachmentStorePath(store.rootDir, app.snapshotPath)?.name !==
      `${SNAPSHOT_FILE}.json`
  ) {
    return false
  }
  try {
    await store.whenWritten(app.snapshotPath)
    const call: unknown = JSON.parse(await readFile(app.snapshotPath, 'utf8'))
    const success = successfulCall(call)
    if (!success && row) {
      verifiedDocuments.get(store)?.delete(documentKey(row, app))
    }
    return success
  } catch {
    return (
      allowResourceRecovery &&
      !!row &&
      verifiedDocuments.get(store)?.get(documentKey(row, app)) === true
    )
  }
}

function successfulCall(call: unknown): boolean {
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

// A preview may already run server scripts. Only a successful call releases its arguments.
export async function readMcpAppSnapshot(
  app: AgentJournalMcpApp,
  includeHtml = true,
  resource?: ResourceRow
): Promise<McpAppSnapshot | null> {
  const store = getAgentSessionAttachmentStore()
  const snapshot = await readStoredSnapshot(app, includeHtml)
  if (snapshot && (app.previewState || app.cancelled || !successfulCall(snapshot))) {
    snapshot.input = null
    if (store && resource) {
      verifiedDocuments.get(store)?.delete(documentKey(resource, app))
    }
  } else if (snapshot && store && resource) {
    const verified =
      verifiedDocuments.get(store) ?? new BoundedMap<string, true>({ maxEntries: 256 })
    verified.set(documentKey(resource, app), true)
    verifiedDocuments.set(store, verified)
  }
  return snapshot
}

/** Only this app's files inside this host's store; null for any other path or a gone file. */
async function readStoredSnapshot(
  app: AgentJournalMcpApp,
  includeHtml: boolean
): Promise<McpAppSnapshot | null> {
  const store = getAgentSessionAttachmentStore()
  const inStore = (path: string, extension: string): boolean =>
    store !== null &&
    parseAgentSessionAttachmentStorePath(store.rootDir, path)?.name ===
      `${SNAPSHOT_FILE}${extension}`
  if (!store || !inStore(app.snapshotPath, '.json') || !inStore(app.documentPath, '.html')) {
    return null
  }
  await Promise.all([store.whenWritten(app.snapshotPath), store.whenWritten(app.documentPath)])
  try {
    const [call, html] = await Promise.all([
      readFile(app.snapshotPath, 'utf8').then((text): unknown => JSON.parse(text)),
      includeHtml ? readFile(app.documentPath, 'utf8') : ''
    ])
    return isRecord(call)
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this host wrote it from a checked snapshot.
        {
          ...(call as Omit<McpAppSnapshot, 'html'>),
          html,
          ...(app.previewState === 'running' ? { preview: true } : {}),
          ...(app.previewState === 'unavailable' ? { result: unavailable, unavailable: true } : {}),
          ...(app.cancelled
            ? {
                result: null,
                cancelled:
                  typeof call.cancelled === 'string'
                    ? call.cancelled
                    : 'The tool ended without a result.'
              }
            : {})
        }
      : null
  } catch {
    return null
  }
}

const unavailable = {
  isError: true,
  content: [
    { type: 'text', text: 'The tool result is unavailable. Check the transcript before retrying.' }
  ]
}
const oversize = 'The tool result exceeds the app size limit.'
const terminalBytes =
  Buffer.byteLength(JSON.stringify({ result: unavailable, unavailable: true })) -
  JSON.stringify({ result: null }).length

export function encodeMcpAppCall(
  call: Omit<McpAppSnapshot, 'html'>
): { bytes: Buffer; cancelled: boolean } | null {
  const encoded = JSON.stringify(call)
  const size = Buffer.byteLength(encoded)
  if (!call.result && !call.cancelled && size + terminalBytes > MCP_APP_MAX_SNAPSHOT_BYTES) {
    return null
  }
  if (size <= MCP_APP_MAX_SNAPSHOT_BYTES) {
    return { bytes: Buffer.from(encoded), cancelled: !!call.cancelled }
  }
  // Never send truncated JSON, or leave the guest waiting for an oversized result.
  const fallback = JSON.stringify({
    ...call,
    input: null,
    ...(call.cancelled
      ? { result: null, cancelled: 'The tool call was cancelled.' }
      : {
          result: { isError: true, content: [{ type: 'text', text: oversize }] },
          unavailable: true
        })
  })
  return Buffer.byteLength(fallback) <= MCP_APP_MAX_SNAPSHOT_BYTES
    ? { bytes: Buffer.from(fallback), cancelled: !!call.cancelled }
    : null
}

/** Complete the same view even if the server now serves different markup or is offline. */
export async function finishMcpAppSnapshot(
  app: AgentJournalMcpApp,
  result: McpAppToolResult | null,
  cancelled?: string
): Promise<AgentJournalMcpApp | null> {
  const store = getAgentSessionAttachmentStore()
  const snapshot = await readStoredSnapshot(app, false)
  if (!store || !snapshot) {
    return null
  }
  const { html: _html, ...call } = snapshot
  const encoded = encodeMcpAppCall({ ...call, result, ...(cancelled ? { cancelled } : {}) })
  if (!encoded) {
    return null
  }
  const snapshotPath = store.storeContent(encoded.bytes, '.json', SNAPSHOT_FILE)
  await store.whenWritten(snapshotPath)
  return (await exists(snapshotPath))
    ? {
        ...app,
        snapshotPath,
        revision: randomUUID(),
        ...(encoded.cancelled ? { cancelled: true } : {})
      }
    : null
}
