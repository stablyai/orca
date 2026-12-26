// An MCP App's document, tool call and result, kept in the chat's attachment store so it renders after its agent is gone.

import { access, readFile } from 'node:fs/promises'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { jsonStringFitsByteLimit } from '#shared/json-stream/node-bounded-json-stringify'
import { dirname, join } from 'node:path'
import {
  MAX_RESOURCE_URI_LENGTH,
  MCP_APP_MAX_SNAPSHOT_BYTES,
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
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isPlainRecord } from '../../../shared/validation/plain-record'

export type McpAppCaptureTarget = {
  server: string
  tool: string
  resourceUri: string
  toolDefinition?: Record<string, unknown>
  input: unknown
  result: McpAppToolResult | null
}

const SNAPSHOT_FILE = 'mcp-app'
const DOCUMENT_SCAN_SLICE_MS = 4

const isNonText = (block: unknown) => isPlainRecord(block) && block.type !== 'text'
export function hasAppData(result: unknown) {
  const { content, structuredContent, _meta, isError } = isPlainRecord(result) ? result : {}
  const data = isPlainRecord(structuredContent) || isPlainRecord(_meta) || isError === true
  return data || (Array.isArray(content) && content.some(isNonText))
}

// Two content paths, names, and a URI that can take six JSON bytes per code unit.
export function mcpAppReferenceBytes(identity?: Pick<AgentJournalMcpApp, 'server' | 'tool'>) {
  const root = getAgentSessionAttachmentStore()?.rootDir ?? ''
  const paths = Buffer.byteLength(JSON.stringify([root, root, identity]))
  return 512 + paths + MAX_RESOURCE_URI_LENGTH * 6
}

/** The first complete app document whose HTML, policy and tool call fit in one reply. */
export async function readMcpAppDocument(
  reply: unknown,
  target: McpAppCaptureTarget
): Promise<{ html: string; meta: Record<string, unknown>; bytes: Buffer } | null> {
  const contents = isPlainRecord(reply) && Array.isArray(reply.contents) ? reply.contents : []
  let call: string | undefined
  let remaining = MCP_APP_MAX_SNAPSHOT_BYTES
  let started = performance.now()
  for (const content of contents) {
    if (performance.now() - started >= DOCUMENT_SCAN_SLICE_MS) {
      await yieldToEventLoop()
      started = performance.now()
    }
    if (
      !isPlainRecord(content) ||
      (content.uri !== undefined && content.uri !== target.resourceUri)
    ) {
      continue
    }
    const mimeType = typeof content.mimeType === 'string' ? content.mimeType : ''
    if (mimeType.replace(/\s+/g, '').toLowerCase() !== MCP_APP_MIME_TYPE) {
      continue
    }
    // UTF-8 is at least a string's length, and base64 decodes to three quarters of its own.
    const html =
      typeof content.text === 'string'
        ? content.text.length <= MCP_APP_MAX_SNAPSHOT_BYTES
          ? content.text
          : null
        : typeof content.blob === 'string' &&
            content.blob.length <= Math.ceil(MCP_APP_MAX_SNAPSHOT_BYTES / 3) * 4
          ? Buffer.from(content.blob, 'base64').toString('utf8')
          : null
    if (html === null || html.trim() === '') {
      continue
    }
    // All candidates share the same tool data, which can itself be several megabytes.
    if (!call) {
      call = JSON.stringify({
        tool: target.toolDefinition,
        input: target.input,
        result: target.result
      })
      remaining -= Buffer.byteLength(call)
      if (remaining < 3) {
        return null
      }
    }
    if (html.length + 2 > remaining) {
      continue
    }
    const meta =
      isPlainRecord(content._meta) && isPlainRecord(content._meta.ui) ? content._meta.ui : {}
    const csp = meta.csp === undefined ? undefined : await readMcpAppCsp(meta.csp)
    const permissions = readMcpAppPermissions(meta.permissions)
    // Prefix the policy fields in place of the tool object's opening brace, preserving file identity.
    const policy = csp || permissions ? JSON.stringify({ csp, permissions }) : undefined
    const policyBytes = policy ? Buffer.byteLength(policy) - 1 : 0
    if (!jsonStringFitsByteLimit(html, remaining - policyBytes)) {
      continue
    }
    const json = policy ? `${policy.slice(0, -1)},${call.slice(1)}` : call
    return { html, meta, bytes: Buffer.from(json) }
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
  const document = await readMcpAppDocument(
    await readResource(target.server, target.resourceUri),
    target
  )
  if (!document) {
    return null
  }
  const documentPath = await storeMcpAppDocument(store, Buffer.from(document.html, 'utf8'))
  const snapshotPath = store.storeContent(document.bytes, '.json', SNAPSHOT_FILE)
  await Promise.all([store.whenWritten(documentPath), store.whenWritten(snapshotPath)])
  // The store swallows a failed write; a row naming a missing file would never render.
  if (!(await exists(documentPath)) || !(await exists(snapshotPath))) {
    return null
  }
  return {
    server: target.server,
    tool: target.tool,
    resourceUri: target.resourceUri,
    snapshotPath,
    documentPath,
    ...(hasAppData(target.result) ? { hasAppData: true } : {}),
    ...(typeof document.meta.prefersBorder === 'boolean'
      ? { prefersBorder: document.meta.prefersBorder }
      : {})
  }
}

type AppFiles = Pick<AgentJournalMcpApp, 'snapshotPath' | 'documentPath'>

async function storedAppFiles(app: AppFiles): Promise<boolean> {
  const store = getAgentSessionAttachmentStore()
  const inStore = (path: string, extension: string): boolean =>
    store !== null &&
    parseAgentSessionAttachmentStorePath(store.rootDir, path)?.name ===
      `${SNAPSHOT_FILE}${extension}`
  if (!store || !inStore(app.snapshotPath, '.json') || !inStore(app.documentPath, '.html')) {
    return false
  }
  await Promise.all([store.whenWritten(app.snapshotPath), store.whenWritten(app.documentPath)])
  return true
}

/** Check for a missing attachment without reading a multi-megabyte app on each replay. */
export async function hasMcpAppFiles(app: AppFiles): Promise<boolean> {
  if (!getAgentSessionAttachmentStore()) {
    throw new Error('Attachment store is unavailable')
  }
  if (!(await storedAppFiles(app))) {
    return false
  }
  try {
    await Promise.all([access(app.snapshotPath), access(app.documentPath)])
    return true
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

/** Only this app's files inside this host's store; null for any other path or a gone file. */
export async function readMcpAppSnapshot(app: AppFiles): Promise<McpAppSnapshot | null> {
  if (!(await storedAppFiles(app))) {
    return null
  }
  try {
    const [call, html] = await Promise.all([
      readFile(app.snapshotPath, 'utf8').then((text): unknown => JSON.parse(text)),
      readFile(app.documentPath, 'utf8')
    ])
    return isPlainRecord(call)
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this host wrote it from a checked snapshot.
        { ...(call as Omit<McpAppSnapshot, 'html'>), html }
      : null
  } catch {
    return null
  }
}
