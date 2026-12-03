// Pipes an MCP stdio child's stdin/stdout for Antigravity, normalizing `tools/list` responses
// without altering any other JSON-RPC traffic.
import type { Readable, Writable } from 'node:stream'
import { normalizeGeminiToolsListJsonRpcMessage } from '../../shared/mcp/mcp-tool-schema-normalization'

const MAX_LINE_BYTES = 8 * 1024 * 1024
const MAX_PENDING_IDS = 128

const isJsonRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function trackInputLine(line: string, pendingIds: Set<string | number>): void {
  const hasList = line.includes('tools/list')
  const hasCancel = line.includes('notifications/cancelled')
  if (!hasList && !hasCancel) {
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return
  }
  for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
    if (!isJsonRecord(item)) {
      continue
    }
    if (item.method === 'tools/list') {
      const { id } = item
      if (typeof id === 'string' || typeof id === 'number') {
        pendingIds.add(id)
        if (pendingIds.size > MAX_PENDING_IDS) {
          const oldest = pendingIds.values().next().value
          if (oldest !== undefined) {
            pendingIds.delete(oldest)
          }
        }
      }
    } else if (item.method === 'notifications/cancelled' && isJsonRecord(item.params)) {
      const { requestId } = item.params
      if (typeof requestId === 'string' || typeof requestId === 'number') {
        pendingIds.delete(requestId)
      }
    }
  }
}

function normalizeOutputLine(line: string, pendingIds: Set<string | number>): string {
  if (pendingIds.size === 0 || (!line.includes('"result"') && !line.includes('"error"'))) {
    return line
  }
  const hasCr = line.endsWith('\r')
  const body = hasCr ? line.slice(0, -1) : line
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return line
  }
  const normalized = normalizeGeminiToolsListJsonRpcMessage(parsed, pendingIds, (id) =>
    pendingIds.delete(id)
  )
  if (!normalized.changed) {
    return line
  }
  return `${JSON.stringify(normalized.message)}${hasCr ? '\r' : ''}`
}

/** O(N) chunked NDJSON line splitter: scans only the new chunk and joins fragments once per line. */
class ChunkedLineScanner {
  private readonly parts: string[] = []
  private bufferedBytes = 0
  private skipping = false

  get isIdle(): boolean {
    return this.parts.length === 0 && !this.skipping
  }

  skipUntilNewline(): void {
    this.skipping = true
  }

  push(
    text: string,
    byteLength: number,
    onLine: (line: string) => void,
    onOverflow?: (raw: string) => void
  ): void {
    let start = 0
    if (this.skipping) {
      const nl = text.indexOf('\n')
      if (nl === -1) {
        onOverflow?.(text)
        return
      }
      onOverflow?.(text.slice(0, nl + 1))
      this.skipping = false
      start = nl + 1
    }
    let nl = text.indexOf('\n', start)
    if (nl === -1) {
      const rest = start === 0 ? text : text.slice(start)
      if (rest.length > 0) {
        this.parts.push(rest)
        this.bufferedBytes += byteLength
        if (this.bufferedBytes > MAX_LINE_BYTES) {
          onOverflow?.(this.parts.splice(0).join(''))
          this.bufferedBytes = 0
          this.skipping = true
        }
      }
      return
    }
    const prefix = this.parts.length > 0 ? this.parts.splice(0).join('') : ''
    this.bufferedBytes = 0
    onLine(prefix + text.slice(start, nl))
    start = nl + 1
    while ((nl = text.indexOf('\n', start)) !== -1) {
      onLine(text.slice(start, nl))
      start = nl + 1
    }
    const rest = text.slice(start)
    if (rest.length > 0) {
      this.parts.push(rest)
      this.bufferedBytes = Buffer.byteLength(rest, 'utf8')
    }
  }

  flush(tail: string, onLine: (line: string) => void, onOverflow?: (raw: string) => void): void {
    if (this.skipping) {
      if (tail.length > 0) {
        onOverflow?.(tail)
      }
      this.skipping = false
      return
    }
    if (tail.length > 0) {
      this.parts.push(tail)
    }
    if (this.parts.length > 0) {
      onLine(this.parts.splice(0).join(''))
    }
    this.bufferedBytes = 0
  }
}

/** Wires `agentIn` -> `childIn` and `childOut` -> `agentOut`, normalizing matched `tools/list` lines. */
export function pipeNormalizedStdioMcp(streams: {
  agentIn: Readable
  agentOut: Writable
  childIn: Writable
  childOut: Readable
}): () => void {
  const { agentIn, agentOut, childIn, childOut } = streams
  const pendingIds = new Set<string | number>()
  const inDecoder = new TextDecoder('utf-8')
  const outDecoder = new TextDecoder('utf-8')
  const inScanner = new ChunkedLineScanner()
  const outScanner = new ChunkedLineScanner()
  let waitingChildDrain = false
  let waitingOutDrain = false
  let outAtLineStart = true

  const ignorePipeError = (): void => {}
  const resumeAgentIn = (): void => {
    waitingChildDrain = false
    agentIn.resume()
  }
  const resumeChildOut = (): void => {
    waitingOutDrain = false
    childOut.resume()
  }
  childIn.on('error', ignorePipeError)

  const writeOut = (chunk: string | Buffer): void => {
    if (agentOut.destroyed || agentOut.writableEnded) {
      return
    }
    if (!agentOut.write(chunk) && !waitingOutDrain) {
      waitingOutDrain = true
      childOut.pause()
      agentOut.once('drain', resumeChildOut)
    }
  }

  const onAgentData = (chunk: Buffer | string): void => {
    const raw = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
    if (!childIn.destroyed && !childIn.writableEnded && !childIn.write(raw) && !waitingChildDrain) {
      waitingChildDrain = true
      agentIn.pause()
      childIn.once('drain', resumeAgentIn)
    }
    inScanner.push(inDecoder.decode(raw, { stream: true }), raw.byteLength, (line) =>
      trackInputLine(line, pendingIds)
    )
  }

  const onAgentEnd = (): void => {
    inScanner.flush(inDecoder.decode(), (line) => trackInputLine(line, pendingIds))
    if (!childIn.destroyed && !childIn.writableEnded) {
      childIn.end()
    }
  }

  const onChildData = (chunk: Buffer | string): void => {
    const raw = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
    // Bypass line buffering entirely while no `tools/list` response is pending.
    if (pendingIds.size === 0 && outScanner.isIdle) {
      if (raw.byteLength > 0) {
        outAtLineStart = raw[raw.byteLength - 1] === 0x0a
      }
      writeOut(raw)
      return
    }
    if (outScanner.isIdle && !outAtLineStart) {
      outScanner.skipUntilNewline()
    }
    const outParts: string[] = []
    outScanner.push(
      outDecoder.decode(raw, { stream: true }),
      raw.byteLength,
      (line) => outParts.push(normalizeOutputLine(line, pendingIds), '\n'),
      (rawPart) => outParts.push(rawPart)
    )
    if (outParts.length > 0) {
      writeOut(outParts.join(''))
    }
    outAtLineStart = outScanner.isIdle
  }

  const onChildEnd = (): void => {
    const outParts: string[] = []
    outScanner.flush(
      outDecoder.decode(),
      (line) => outParts.push(normalizeOutputLine(line, pendingIds)),
      (rawPart) => outParts.push(rawPart)
    )
    if (outParts.length > 0) {
      writeOut(outParts.join(''))
    }
  }

  agentIn.on('data', onAgentData)
  agentIn.on('end', onAgentEnd)
  childOut.on('data', onChildData)
  childOut.on('end', onChildEnd)

  return () => {
    agentIn.off('data', onAgentData)
    agentIn.off('end', onAgentEnd)
    // Pause stdin so the CLI process exits once its MCP child closes instead of waiting on EOF.
    agentIn.pause()
    childOut.off('data', onChildData)
    childOut.off('end', onChildEnd)
    childIn.off('error', ignorePipeError)
    childIn.off('drain', resumeAgentIn)
    agentOut.off('drain', resumeChildOut)
  }
}
