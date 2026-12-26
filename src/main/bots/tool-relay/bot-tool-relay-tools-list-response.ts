// Normalizes `tools/list` HTTP responses (application/json and text/event-stream) passing through
// BotToolRelay for Antigravity with O(n) incremental framing, cooperative main-thread yields, and
// a strict 16 MiB host-wide byte budget held through client drain with clearable I/O deadlines.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { OversizedMcpFrameSample } from '#shared/mcp-servers/node-mcp-frame-sample'
import {
  normalizeMcpToolsListMessageAsync,
  retireSampledRpcIds,
  takeMatchedResponseIds,
  toolsListRequestIds
} from '../../../shared/mcp-servers/mcp-tools-list-jsonrpc'
import {
  createNormalizeByteBudget,
  findNextSseEventEnd,
  INITIAL_CHUNKED_RESERVE_BYTES,
  MAX_NORMALIZED_BODY_BYTES,
  mayNeedSchemaNormalization,
  OUTPUT_EXPANSION_FACTOR,
  readNextChunk,
  withIoDeadline,
  writeChunk,
  type SseScanState,
  writeSplitTrailingLf
} from './bot-tool-relay-normalize-budget'
import { streamUpstreamResponse, writeUpstreamHeaders } from './bot-tool-relay-upstream'

const MAX_TOOLS_LIST_REQUEST_BYTES = 16 * 1024

async function normalizeSseEventAsync(
  rawEvent: Buffer,
  remainingIds: Set<string | number>,
  signal: AbortSignal,
  stripLeadingBom: boolean
): Promise<Buffer> {
  if (remainingIds.size === 0) {
    return rawEvent
  }
  const rawText = rawEvent.toString('utf8')
  const hadBom = stripLeadingBom && rawText.startsWith('\uFEFF')
  const text = hadBom ? rawText.slice(1) : rawText
  const separator = /(\r\n|\r|\n){2}$/.exec(text)?.[0] ?? ''
  const lineEnding = separator.startsWith('\r\n')
    ? '\r\n'
    : separator.startsWith('\r')
      ? '\r'
      : '\n'
  const dataLines: string[] = []
  const otherLines: string[] = []
  for (const line of (separator ? text.slice(0, -separator.length) : text).split(/\r\n|\r|\n/)) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(line[5] === ' ' ? 6 : 5))
    } else {
      otherLines.push(line)
    }
  }
  if (dataLines.length === 0) {
    return rawEvent
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(dataLines.join('\n'))
  } catch {
    return rawEvent
  }
  const matched = takeMatchedResponseIds(parsed, remainingIds)
  if (matched.size === 0 || !mayNeedSchemaNormalization(rawEvent)) {
    return rawEvent
  }
  const normalized = await normalizeMcpToolsListMessageAsync(parsed, matched, signal)
  return normalized === parsed
    ? rawEvent
    : Buffer.from(
        `${hadBom ? '\uFEFF' : ''}${[...otherLines, `data: ${JSON.stringify(normalized)}`].join(lineEnding)}${separator}`,
        'utf8'
      )
}

async function streamNormalizedJsonResponse(
  res: ServerResponse,
  upstream: Response,
  ids: ReadonlySet<string | number>,
  signal: AbortSignal
): Promise<void> {
  const reader = upstream.body!.getReader()
  const budget = createNormalizeByteBudget()
  const chunks: Buffer[] = []
  let size = 0
  let passthrough = false
  try {
    const declared = Number(upstream.headers.get('content-length') ?? Number.NaN)
    if (Number.isFinite(declared) && declared > MAX_NORMALIZED_BODY_BYTES) {
      passthrough = true
    } else {
      const initial =
        Number.isFinite(declared) && declared > 0
          ? declared * OUTPUT_EXPANSION_FACTOR
          : INITIAL_CHUNKED_RESERVE_BYTES
      await withIoDeadline(signal, (s) => budget.reserveInitial(initial, s))
    }
    writeUpstreamHeaders(res, upstream)
    for (;;) {
      const { done, value } = await readNextChunk(reader, signal, !passthrough)
      if (done) {
        break
      }
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      if (passthrough) {
        await writeChunk(res, chunk, signal)
      } else if (!budget.tryGrowForInput(size + chunk.length)) {
        passthrough = true
        for (const buffered of chunks.splice(0)) {
          await writeChunk(res, buffered, signal, true)
        }
        size = 0
        budget.release()
        await writeChunk(res, chunk, signal)
      } else {
        chunks.push(chunk)
        size += chunk.length
      }
    }
    if (!passthrough && size > 0) {
      const raw = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, size)
      chunks.length = 0
      let payload = raw
      if (mayNeedSchemaNormalization(raw)) {
        try {
          const parsed: unknown = JSON.parse(raw.toString('utf8'))
          const normalized = await normalizeMcpToolsListMessageAsync(parsed, ids, signal)
          if (normalized !== parsed) {
            payload = Buffer.from(JSON.stringify(normalized), 'utf8')
          }
        } catch {
          // Malformed JSON passes through untouched.
        }
      }
      await writeChunk(res, budget.settleToOutput(payload.length) ? payload : raw, signal, true)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    chunks.length = 0
    budget.release()
  }
  res.end()
}

function sampledSseData(sample: Buffer, tail: boolean): string {
  const lines = sample
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/)
  return lines
    .filter((line, i) => (tail && i === 0) || line.startsWith('data:'))
    .map((line) => line.replace(/^data: ?/, ''))
    .join('\n')
}

async function streamNormalizedSseResponse(
  res: ServerResponse,
  upstream: Response,
  ids: ReadonlySet<string | number>,
  signal: AbortSignal
): Promise<void> {
  const reader = upstream.body!.getReader()
  const budget = createNormalizeByteBudget()
  const remainingIds = new Set(ids)
  const eventChunks: Buffer[] = []
  let eventSize = 0
  let oversized: OversizedMcpFrameSample | undefined
  let isFirstEvent = true
  const scanState: SseScanState = { afterCr: false, lineEnded: false, pendingTrailingLf: false }

  const flushEvent = async (raw: Buffer): Promise<void> => {
    const normalized = await normalizeSseEventAsync(raw, remainingIds, signal, isFirstEvent)
    isFirstEvent = false
    await writeChunk(res, budget.settleToOutput(normalized.length) ? normalized : raw, signal, true)
    budget.release()
  }
  const flushOversizedStart = async (tail: Buffer): Promise<OversizedMcpFrameSample> => {
    eventChunks.push(tail)
    const sample = new OversizedMcpFrameSample(eventChunks)
    eventChunks.pop()
    eventSize = 0
    for (const part of eventChunks) {
      await writeChunk(res, part, signal, true)
    }
    eventChunks.length = 0
    budget.release()
    await writeChunk(res, tail, signal)
    return sample
  }
  const finishOversized = ({ head, tail }: OversizedMcpFrameSample): void => {
    retireSampledRpcIds([sampledSseData(head, false), sampledSseData(tail, true)], remainingIds)
  }

  try {
    await withIoDeadline(signal, (s) => budget.reserveInitial(INITIAL_CHUNKED_RESERVE_BYTES, s))
    writeUpstreamHeaders(res, upstream)
    for (;;) {
      if (remainingIds.size > 0 && !oversized && budget.held === 0) {
        await withIoDeadline(signal, (s) => budget.reserveInitial(INITIAL_CHUNKED_RESERVE_BYTES, s))
      }
      const { done, value } = await readNextChunk(reader, signal, budget.held > 0)
      if (done) {
        break
      }
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      let cursor = await writeSplitTrailingLf(res, chunk, scanState, signal, budget.held > 0)
      while (cursor < chunk.length) {
        if (remainingIds.size === 0 && eventSize === 0 && !oversized) {
          budget.release()
          await writeChunk(res, cursor === 0 ? chunk : chunk.subarray(cursor), signal)
          break
        }
        if (!oversized && budget.held === 0) {
          await withIoDeadline(signal, (s) =>
            budget.reserveInitial(INITIAL_CHUNKED_RESERVE_BYTES, s)
          )
        }
        const boundaryEnd = findNextSseEventEnd(chunk, cursor, scanState)
        if (boundaryEnd === -1) {
          const tail = chunk.subarray(cursor)
          if (oversized) {
            oversized.append(tail)
            await writeChunk(res, tail, signal)
          } else if (budget.tryGrowForInput(eventSize + tail.length)) {
            eventChunks.push(Buffer.from(tail))
            eventSize += tail.length
          } else {
            isFirstEvent = false
            oversized = await flushOversizedStart(tail)
          }
          break
        }
        const segment = chunk.subarray(cursor, boundaryEnd)
        cursor = boundaryEnd
        if (oversized) {
          oversized.append(segment)
          finishOversized(oversized)
          oversized = undefined
          await writeChunk(res, segment, signal)
        } else if (!budget.tryGrowForInput(eventSize + segment.length)) {
          isFirstEvent = false
          finishOversized(await flushOversizedStart(segment))
        } else {
          const assembled =
            eventChunks.length === 0
              ? segment
              : Buffer.concat([...eventChunks, segment], eventSize + segment.length)
          eventChunks.length = 0
          eventSize = 0
          await flushEvent(assembled)
        }
      }
    }
    if (!oversized && eventChunks.length > 0) {
      const tail = Buffer.concat(eventChunks.splice(0), eventSize)
      eventSize = 0
      await flushEvent(tail)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    eventChunks.length = 0
    budget.release()
  }
  res.end()
}

export async function streamRelayUpstreamResponse(
  req: IncomingMessage,
  res: ServerResponse,
  upstream: Response,
  body: Buffer | undefined,
  normalizeForAntigravity: boolean,
  signal: AbortSignal
): Promise<void> {
  const contentType = (upstream.headers.get('content-type') ?? '').toLowerCase()
  const isJson = contentType.includes('application/json')
  const isSse = contentType.includes('text/event-stream')
  if (
    !normalizeForAntigravity ||
    req.method !== 'POST' ||
    !upstream.ok ||
    upstream.status === 204 ||
    !upstream.body ||
    (!isJson && !isSse) ||
    !body ||
    body.length > MAX_TOOLS_LIST_REQUEST_BYTES ||
    (!body.includes('tools/list') && !body.includes('tools\\/list'))
  ) {
    await streamUpstreamResponse(res, upstream, signal)
    return
  }
  let ids: Set<string | number>
  try {
    ids = toolsListRequestIds(JSON.parse(body.toString('utf8')))
  } catch {
    ids = new Set()
  }
  if (ids.size === 0) {
    await streamUpstreamResponse(res, upstream, signal)
    return
  }
  await (isJson
    ? streamNormalizedJsonResponse(res, upstream, ids, signal)
    : streamNormalizedSseResponse(res, upstream, ids, signal))
}
