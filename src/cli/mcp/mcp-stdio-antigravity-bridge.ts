// Bridges parent/child MCP stdio streams while normalizing `tools/list` schemas for Antigravity
// (missing array `items`, Go-incompatible regexes). Uses an O(n) doubling-slab line framer, one
// drain listener per direction, bounded client inspection, and zero-copy raw passthrough whenever
// no `tools/list` request is in flight.
import type { Readable, Writable } from 'node:stream'
import {
  normalizeMcpToolsListMessage,
  retireSampledRpcIds,
  takeMatchedResponseIds,
  toolsListRequestIds
} from '../../shared/mcp-servers/mcp-tools-list-jsonrpc'
import { isPlainRecord } from '../../shared/validation/plain-record'

const MAX_SERVER_LINE_BYTES = 16 * 1024 * 1024
/** Client `tools/list` and `notifications/cancelled` lines are tiny; skip buffering larger calls. */
const MAX_CLIENT_INSPECT_BYTES = 16 * 1024
const MAX_PENDING_IDS = 1_024
const OVERSIZED_SAMPLE_BYTES = 512
const EMPTY_BUFFER = Buffer.alloc(0)

const appendTailSample = (prev: Buffer, chunk: Buffer): Buffer =>
  Buffer.from(
    (chunk.length >= OVERSIZED_SAMPLE_BYTES || prev.length === 0
      ? chunk
      : Buffer.concat([prev, chunk])
    ).subarray(-OVERSIZED_SAMPLE_BYTES)
  )

type LineFrameHandlers = {
  onLine: (line: Buffer, newline: Buffer) => void
  onOversized?: (raw: Buffer) => void
  onOversizedLineEnd?: (head: Buffer, tail: Buffer) => void
  shouldBufferTail?: () => boolean
  onPassthroughTail?: (raw: Buffer) => void
}

/** O(n) doubling-slab raw-byte line framer: keeps one Buffer regardless of chunk fragmentation. */
class RawLineFramer {
  private buf: Buffer | null
  private len: number
  private oversized: boolean
  private oversizedHead: Buffer
  private oversizedTail: Buffer

  constructor(private readonly maxLineBytes: number) {
    this.buf = null
    this.len = 0
    this.oversized = false
    this.oversizedHead = EMPTY_BUFFER
    this.oversizedTail = EMPTY_BUFFER
  }

  get hasPending(): boolean {
    return this.len > 0 || this.oversized
  }

  private append(part: Buffer): void {
    const needed = this.len + part.length
    if (!this.buf || needed > this.buf.length) {
      let cap = this.buf ? this.buf.length : 1024
      while (cap < needed) {
        cap = Math.min(this.maxLineBytes, cap * 2)
      }
      const next = Buffer.allocUnsafe(Math.max(cap, needed))
      if (this.buf && this.len > 0) {
        this.buf.copy(next, 0, 0, this.len)
      }
      this.buf = next
    }
    part.copy(this.buf, this.len)
    this.len = needed
  }

  private beginOversized(extra: Buffer, onOversized?: (raw: Buffer) => void): void {
    const buffered = this.buf && this.len > 0 ? this.buf.subarray(0, this.len) : null
    this.oversizedHead = Buffer.from((buffered ?? extra).subarray(0, OVERSIZED_SAMPLE_BYTES))
    this.oversizedTail = appendTailSample(EMPTY_BUFFER, extra)
    if (buffered) {
      onOversized?.(buffered)
    }
    onOversized?.(extra)
    this.buf = null
    this.len = 0
  }

  private finishOversized(onOversizedLineEnd?: (head: Buffer, tail: Buffer) => void): void {
    onOversizedLineEnd?.(this.oversizedHead, this.oversizedTail)
    this.oversizedHead = EMPTY_BUFFER
    this.oversizedTail = EMPTY_BUFFER
  }

  push(chunk: Buffer, handlers: LineFrameHandlers): void {
    const { onLine, onOversized, onOversizedLineEnd, shouldBufferTail, onPassthroughTail } =
      handlers
    let cursor = 0
    while (cursor < chunk.length) {
      const nl = chunk.indexOf(0x0a, cursor)
      if (nl === -1) {
        const tail = chunk.subarray(cursor)
        if (this.oversized) {
          this.oversizedTail = appendTailSample(this.oversizedTail, tail)
          onOversized?.(tail)
        } else if (this.len === 0 && shouldBufferTail && !shouldBufferTail()) {
          onPassthroughTail?.(tail)
        } else if (this.len + tail.length > this.maxLineBytes) {
          this.oversized = true
          this.beginOversized(tail, onOversized)
        } else {
          this.append(tail)
        }
        return
      }
      const lineStart = cursor
      const segment = chunk.subarray(cursor, nl)
      const newline = chunk.subarray(nl, nl + 1)
      cursor = nl + 1
      if (this.oversized) {
        this.oversized = false
        const segWithNl = chunk.subarray(lineStart, cursor)
        this.oversizedTail = appendTailSample(this.oversizedTail, segWithNl)
        onOversized?.(segWithNl)
        this.finishOversized(onOversizedLineEnd)
      } else if (this.len + segment.length > this.maxLineBytes) {
        this.beginOversized(chunk.subarray(lineStart, cursor), onOversized)
        this.finishOversized(onOversizedLineEnd)
      } else if (this.len === 0) {
        onLine(segment, newline)
      } else {
        this.append(segment)
        const assembled = this.buf!.subarray(0, this.len)
        this.buf = null
        this.len = 0
        onLine(assembled, newline)
      }
    }
  }

  finish(onLine: (line: Buffer, newline: Buffer) => void): void {
    if (this.oversized || this.len === 0) {
      this.clear()
      return
    }
    const tail = this.buf!.subarray(0, this.len)
    this.clear()
    onLine(tail, EMPTY_BUFFER)
  }

  clear(): void {
    this.buf = null
    this.len = 0
    this.oversized = false
    this.oversizedHead = EMPTY_BUFFER
    this.oversizedTail = EMPTY_BUFFER
  }
}

/** Single-listener backpressure writer for one `(source, sink)` direction; notifies on broken sink. */
class BackpressureWriter {
  private draining: boolean
  private detached: boolean
  private readonly onDrain: () => void
  private readonly onSinkBroken: () => void

  constructor(
    private readonly source: Readable,
    private readonly sink: Writable,
    private readonly onBroken?: () => void
  ) {
    this.draining = false
    this.detached = false
    this.onDrain = (): void => {
      this.draining = false
      if (!this.detached && !this.source.destroyed) {
        this.source.resume()
      }
    }
    this.onSinkBroken = (): void => {
      if (!this.detached) {
        this.detach()
        this.onBroken?.()
      }
    }
    this.sink.on('error', this.onSinkBroken).on('close', this.onSinkBroken)
  }

  write(chunk: Buffer): void {
    if (this.detached || this.sink.destroyed || !this.sink.writable) {
      return
    }
    if (!this.sink.write(chunk) && !this.draining) {
      this.draining = true
      this.source.pause()
      this.sink.once('drain', this.onDrain)
    }
  }

  detach(): void {
    if (this.detached) {
      return
    }
    this.detached = true
    if (this.draining) {
      this.draining = false
      this.sink.off('drain', this.onDrain)
    }
    this.sink.off('error', this.onSinkBroken).off('close', this.onSinkBroken)
  }
}

function trackClientLine(line: Buffer, pendingIds: Set<string | number>): void {
  const mayBeToolsList = line.includes('tools/list') || line.includes('tools\\/list')
  const mayBeCancel =
    pendingIds.size > 0 &&
    (line.includes('notifications/cancelled') || line.includes('notifications\\/cancelled'))
  if (!mayBeToolsList && !mayBeCancel) {
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(line.toString('utf8'))
  } catch {
    return
  }
  if (mayBeToolsList) {
    for (const id of toolsListRequestIds(parsed)) {
      if (pendingIds.size >= MAX_PENDING_IDS) {
        pendingIds.delete(pendingIds.values().next().value!)
      }
      pendingIds.add(id)
    }
  }
  if (mayBeCancel) {
    for (const e of Array.isArray(parsed) ? parsed : [parsed]) {
      const p =
        isPlainRecord(e) && e.method === 'notifications/cancelled' && !Object.hasOwn(e, 'id')
          ? e.params
          : null
      const id = isPlainRecord(p) ? p.requestId : undefined
      if (typeof id === 'string' || typeof id === 'number') {
        pendingIds.delete(id)
      }
    }
  }
}

function transformServerLine(
  line: Buffer,
  newline: Buffer,
  pendingIds: Set<string | number>
): Buffer {
  if (pendingIds.size === 0) {
    return newline.length > 0 ? Buffer.concat([line, newline]) : line
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(line.toString('utf8'))
  } catch {
    return newline.length > 0 ? Buffer.concat([line, newline]) : line
  }
  const matched = takeMatchedResponseIds(parsed, pendingIds)
  const normalized = matched.size > 0 ? normalizeMcpToolsListMessage(parsed, matched) : parsed
  if (normalized === parsed) {
    return newline.length > 0 ? Buffer.concat([line, newline]) : line
  }
  const suffix = line.at(-1) === 0x0d && newline.length === 1 ? '\r\n' : newline.toString('utf8')
  return Buffer.from(`${JSON.stringify(normalized)}${suffix}`, 'utf8')
}

export type StdioBridgeStreams = {
  clientIn: Readable
  clientOut: Writable
  childIn: Writable
  childOut: Readable
  /** Called once if `clientOut` errors or closes so the owner can tear down a backpressured child. */
  onBrokenSink?: () => void
}

/** Wires client/child stdio streams for a command MCP server and returns a cleanup callback. */
export function attachStdioAntigravityBridge(streams: StdioBridgeStreams): () => void {
  const { clientIn, clientOut, childIn, childOut, onBrokenSink } = streams
  const pendingIds = new Set<string | number>()
  const inFramer = new RawLineFramer(MAX_CLIENT_INSPECT_BYTES)
  const outFramer = new RawLineFramer(MAX_SERVER_LINE_BYTES)
  let detached = false
  const detach = (): void => {
    if (detached) {
      return
    }
    detached = true
    toChild.detach()
    toClient.detach()
    clientIn.off('data', onClientData).off('end', onClientEnd).pause()
    childOut.off('data', onChildData).off('end', onChildEnd)
    inFramer.clear()
    outFramer.clear()
    pendingIds.clear()
  }
  const toChild = new BackpressureWriter(clientIn, childIn)
  const toClient = new BackpressureWriter(childOut, clientOut, () => {
    detach()
    onBrokenSink?.()
  })
  const onClientLine = (line: Buffer): void => trackClientLine(line, pendingIds)
  const clientHandlers: LineFrameHandlers = { onLine: onClientLine }
  const onClientData = (raw: Buffer | string): void => {
    const chunk = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw
    toChild.write(chunk)
    inFramer.push(chunk, clientHandlers)
  }
  const onClientEnd = (): void => {
    inFramer.finish(onClientLine)
    if (!childIn.destroyed) {
      childIn.end()
    }
  }
  const serverHandlers: LineFrameHandlers = {
    onLine: (line, newline) => toClient.write(transformServerLine(line, newline, pendingIds)),
    onOversized: (raw) => toClient.write(raw),
    onOversizedLineEnd: (head, tail) =>
      retireSampledRpcIds([head.toString('utf8'), tail.toString('utf8')], pendingIds),
    shouldBufferTail: () => pendingIds.size > 0,
    onPassthroughTail: (raw) => toClient.write(raw)
  }
  const onChildData = (raw: Buffer | string): void => {
    const chunk = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw
    if (pendingIds.size === 0 && !outFramer.hasPending) {
      toClient.write(chunk)
    } else {
      outFramer.push(chunk, serverHandlers)
    }
  }
  const onChildEnd = (): void => {
    outFramer.finish(serverHandlers.onLine)
    pendingIds.clear()
  }
  clientIn.on('data', onClientData).on('end', onClientEnd)
  childOut.on('data', onChildData).on('end', onChildEnd)
  return detach
}
