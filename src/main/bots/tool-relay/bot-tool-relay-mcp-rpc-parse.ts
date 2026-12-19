// Bounded JSON and SSE JSON-RPC response parser for direct MCP HTTP RPC calls.
import { MCP_APP_MAX_SNAPSHOT_BYTES } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { findNextSseEventEnd, type SseScanState } from './bot-tool-relay-normalize-budget'

// Allow room for JSON escaping overhead above the snapshot cap.
export const MAX_MCP_HTTP_RPC_RESPONSE_BYTES = MCP_APP_MAX_SNAPSHOT_BYTES * 2 + 256 * 1024

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function rpcErrorMessage(error: unknown, method: string): string {
  if (isRecord(error) && typeof error.message === 'string' && error.message.length > 0) {
    return error.message
  }
  return `MCP ${method} failed.`
}

function extractMatchedRpcEntry(
  parsed: unknown,
  id: number
): { ok: true; result: unknown } | { ok: false; error: unknown } | null {
  for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
    if (!isRecord(entry) || Object.hasOwn(entry, 'method') || entry.id !== id) {
      continue
    }
    if (Object.hasOwn(entry, 'error') && entry.error !== undefined) {
      return { ok: false, error: entry.error }
    }
    if (Object.hasOwn(entry, 'result')) {
      return { ok: true, result: entry.result }
    }
  }
  return null
}

function parseSseData(rawEvent: Buffer, stripLeadingBom: boolean): unknown {
  const rawText = rawEvent.toString('utf8')
  const text = stripLeadingBom && rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText
  const separator = /(\r\n|\r|\n){2}$/.exec(text)?.[0] ?? ''
  const dataLines: string[] = []
  for (const line of (separator ? text.slice(0, -separator.length) : text).split(/\r\n|\r|\n/)) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(line[5] === ' ' ? 6 : 5))
    }
  }
  if (dataLines.length === 0) {
    return null
  }
  try {
    return JSON.parse(dataLines.join('\n'))
  } catch {
    return null
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    return ''
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      size += value.byteLength
      if (size > maxBytes) {
        throw new Error('The MCP server response was too large.')
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

async function readSseRpcResponse(
  response: Response,
  id: number,
  method: string,
  maxBytes: number
): Promise<unknown> {
  if (!response.body) {
    throw new Error(`MCP ${method} returned an empty stream.`)
  }
  const reader = response.body.getReader()
  const eventChunks: Buffer[] = []
  let eventSize = 0
  let isFirstEvent = true
  const scanState: SseScanState = { afterCr: false, lineEnded: false, pendingTrailingLf: false }
  const checkEvent = (raw: Buffer) => {
    const parsed = parseSseData(raw, isFirstEvent)
    isFirstEvent = false
    return extractMatchedRpcEntry(parsed, id)
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      let cursor = scanState.pendingTrailingLf && chunk[0] === 0x0a ? 1 : 0
      scanState.pendingTrailingLf = false
      while (cursor < chunk.length) {
        const boundaryEnd = findNextSseEventEnd(chunk, cursor, scanState)
        if (boundaryEnd === -1) {
          const tail = chunk.subarray(cursor)
          eventSize += tail.length
          if (eventSize > maxBytes) {
            throw new Error('The MCP server response was too large.')
          }
          eventChunks.push(Buffer.from(tail))
          break
        }
        const segment = chunk.subarray(cursor, boundaryEnd)
        cursor = boundaryEnd
        if (eventSize + segment.length > maxBytes) {
          throw new Error('The MCP server response was too large.')
        }
        const assembled =
          eventChunks.length === 0
            ? segment
            : Buffer.concat([...eventChunks, segment], eventSize + segment.length)
        eventChunks.length = 0
        eventSize = 0
        const matched = checkEvent(assembled)
        if (matched) {
          await reader.cancel().catch(() => {})
          if (!matched.ok) {
            throw new Error(rpcErrorMessage(matched.error, method))
          }
          return matched.result
        }
      }
    }
    if (eventChunks.length > 0) {
      const matched = checkEvent(Buffer.concat(eventChunks, eventSize))
      if (matched) {
        if (!matched.ok) {
          throw new Error(rpcErrorMessage(matched.error, method))
        }
        return matched.result
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  }
  throw new Error(`MCP ${method} returned no response.`)
}

/** Parses a bounded JSON or SSE Streamable HTTP MCP JSON-RPC response for `id`. */
export async function parseMcpHttpRpcResponse(
  response: Response,
  id: number,
  method: string,
  maxBytes = MAX_MCP_HTTP_RPC_RESPONSE_BYTES
): Promise<unknown> {
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
  if (contentType.includes('text/event-stream')) {
    return readSseRpcResponse(response, id, method, maxBytes)
  }
  const text = await readBoundedText(response, maxBytes)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`MCP ${method} returned invalid JSON.`)
  }
  const matched = extractMatchedRpcEntry(parsed, id)
  if (!matched) {
    throw new Error(`MCP ${method} returned no response.`)
  }
  if (!matched.ok) {
    throw new Error(rpcErrorMessage(matched.error, method))
  }
  return matched.result
}
