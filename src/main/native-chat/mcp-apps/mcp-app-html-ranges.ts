import { open } from 'node:fs/promises'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { mcpAppPageEnd } from '../../../shared/native-chat/mcp-apps/mcp-app-document-pages'
import { MCP_APP_MAX_HTML_BYTES } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { AgentSessionMcpAppDocumentResult } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'
import { parseAgentSessionAttachmentStorePath } from '../agent-session-attachments/agent-session-attachment-references'
import { getAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'

type Page = { start: number; end: number; position: number; bytes: number }
// Immutable content paths. At most 33 page boundaries per document, even for all-ASCII HTML.
const indexes = new BoundedMap<string, Page[]>({ maxEntries: 1024 })

export function indexMcpAppHtml(path: string, html: string): void {
  if (indexes.has(path) || html.length > MCP_APP_MAX_HTML_BYTES) {
    return
  }
  const pages: Page[] = []
  let position = 0
  for (let start = 0; start < html.length;) {
    const end = mcpAppPageEnd(html, start)
    const bytes = Buffer.byteLength(html.slice(start, end))
    pages.push({ start, end, position, bytes })
    position += bytes
    start = end
  }
  if (position <= MCP_APP_MAX_HTML_BYTES) {
    indexes.set(path, pages)
  }
}

export async function readMcpAppHtmlRange(
  path: string,
  revision: string,
  offset: number
): Promise<AgentSessionMcpAppDocumentResult> {
  const store = getAgentSessionAttachmentStore()
  const gone = { ok: false, reason: 'gone' } as const
  if (
    !store ||
    parseAgentSessionAttachmentStorePath(store.rootDir, path)?.name !== 'mcp-app.html'
  ) {
    return gone
  }
  try {
    await using file = await open(path, 'r')
    const size = (await file.stat()).size
    if (size > MCP_APP_MAX_HTML_BYTES) {
      return gone
    }
    if (!indexes.has(path)) {
      // A restarted host lost the first page's byte index. Rebuild it once without tool data.
      indexMcpAppHtml(path, await file.readFile('utf8'))
    }
    const pages = indexes.get(path)
    const last = pages?.at(-1)
    const page = pages?.find((candidate) => candidate.start === offset)
    if (!page || !last || last.position + last.bytes !== size) {
      return gone
    }
    const buffer = Buffer.alloc(page.bytes)
    let read = 0
    while (read < buffer.length) {
      const { bytesRead } = await file.read(
        buffer,
        read,
        buffer.length - read,
        page.position + read
      )
      if (!bytesRead) {
        return gone
      }
      read += bytesRead
    }
    const html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer)
    if (html.length !== page.end - page.start) {
      return gone
    }
    return {
      ok: true,
      revision,
      htmlLength: last.end,
      snapshot: { html, input: null, result: null }
    }
  } catch {
    return gone
  }
}
