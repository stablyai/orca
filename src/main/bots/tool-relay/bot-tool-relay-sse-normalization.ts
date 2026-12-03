// Normalizes MCP `tools/list` SSE streams in-flight for Antigravity/Gemini relay calls with O(N) scanning.
import { once } from 'node:events'
import type { ServerResponse } from 'node:http'
import { normalizeGeminiToolsListJsonRpcMessage } from '../../../shared/mcp/mcp-tool-schema-normalization'
import { upstreamResponseHeaders } from './bot-tool-relay-upstream'

const LINE_SPLIT = /\r\n|\n|\r/

export type NormalizationBudget = {
  maxPerResponse: number
  reserve: (bytes: number) => boolean
  release: (bytes: number) => void
}

export async function writeWithBackpressure(
  res: ServerResponse,
  chunk: string | Uint8Array,
  signal: AbortSignal
): Promise<void> {
  if (!res.write(chunk)) {
    await once(res, 'drain', { signal })
  }
}

function normalizeSseEventBlock(
  block: string,
  listIds: ReadonlySet<string | number>,
  onMatchedId: (id: string | number) => void
): string {
  if (!block.includes('"result"') && !block.includes('"error"')) {
    return block
  }
  const eol = block.includes('\r\n') ? '\r\n' : '\n'
  const otherLines: string[] = []
  const dataLines: string[] = []
  for (const line of block.split(LINE_SPLIT)) {
    if (line.startsWith('data:')) {
      const value = line.slice(5)
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value)
    } else {
      otherLines.push(line)
    }
  }
  if (dataLines.length === 0) {
    return block
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(dataLines.join('\n'))
  } catch {
    return block
  }
  const normalized = normalizeGeminiToolsListJsonRpcMessage(parsed, listIds, onMatchedId)
  if (!normalized.changed) {
    return block
  }
  return [...otherLines, `data: ${JSON.stringify(normalized.message)}`].join(eol)
}

/** Streams an upstream SSE response, coalescing normalized events into one write per incoming chunk. */
export async function streamNormalizedSseResponse(
  res: ServerResponse,
  upstream: Response,
  listIds: ReadonlySet<string | number>,
  budget: NormalizationBudget,
  signal: AbortSignal,
  onMatchedId: (id: string | number) => void
): Promise<void> {
  res.writeHead(upstream.status, upstreamResponseHeaders(upstream))
  res.flushHeaders()
  const reader = upstream.body!.getReader()
  const decoder = new TextDecoder('utf-8')
  const boundary = /\r\n\r\n|\n\n|\r\r/g
  const parts: string[] = []
  let tail = ''
  let reserved = 0
  let passthrough = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (passthrough) {
        await writeWithBackpressure(res, value, signal)
        continue
      }
      const chunk = decoder.decode(value, { stream: true })
      const window = tail + chunk
      boundary.lastIndex = 0
      const first = boundary.exec(window)
      if (!first) {
        if (
          reserved + value.byteLength > budget.maxPerResponse ||
          !budget.reserve(value.byteLength)
        ) {
          passthrough = true
          budget.release(reserved)
          reserved = 0
          await writeWithBackpressure(res, `${parts.splice(0).join('')}${chunk}`, signal)
          tail = ''
          continue
        }
        parts.push(chunk)
        tail = window.slice(-3)
        reserved += value.byteLength
        continue
      }
      const combined = `${parts.splice(0).join('')}${chunk}`
      budget.release(reserved)
      reserved = 0
      const offset = combined.length - window.length
      let cursor = 0
      let match: RegExpExecArray | null = first
      const outParts: string[] = []
      while (match !== null) {
        const end = offset + match.index
        const sep = match[0]
        outParts.push(
          normalizeSseEventBlock(combined.slice(cursor, end), listIds, onMatchedId),
          sep
        )
        cursor = end + sep.length
        match = boundary.exec(window)
      }
      if (outParts.length > 0) {
        await writeWithBackpressure(res, outParts.join(''), signal)
      }
      const rest = combined.slice(cursor)
      tail = rest.slice(-3)
      if (rest.length > 0) {
        const restBytes = Buffer.byteLength(rest, 'utf8')
        if (restBytes > budget.maxPerResponse || !budget.reserve(restBytes)) {
          passthrough = true
          await writeWithBackpressure(res, rest, signal)
          tail = ''
        } else {
          parts.push(rest)
          reserved = restBytes
        }
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    budget.release(reserved)
  }
  if (!passthrough) {
    const end = decoder.decode()
    if (end.length > 0) {
      parts.push(end)
    }
    if (parts.length > 0) {
      await writeWithBackpressure(
        res,
        normalizeSseEventBlock(parts.join(''), listIds, onMatchedId),
        signal
      )
    }
  }
  res.end()
}
