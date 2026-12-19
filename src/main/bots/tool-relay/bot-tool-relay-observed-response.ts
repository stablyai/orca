// Bounded zero-mutation JSON and SSE response observation for MCP Apps relay capture.
import type { ServerResponse } from 'node:http'
import {
  retireSampledRpcIds,
  takeMatchedResponseIds
} from '../../../shared/mcp-servers/mcp-tools-list-jsonrpc'
import { MCP_APP_MAX_SNAPSHOT_BYTES } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  extractInitializeProtocolVersion,
  extractToolsCallRequests,
  observeToolCallResponses,
  observeToolsListResponses,
  parseSseEventJson
} from './bot-tool-relay-mcp-apps-protocol'
import {
  appendSampleTail,
  findNextSseEventEnd,
  MAX_NORMALIZED_BODY_BYTES,
  OVERSIZED_SAMPLE_BYTES,
  writeChunk,
  type SseScanState,
  writeSplitTrailingLf
} from './bot-tool-relay-normalize-budget'
import { streamUpstreamResponse, writeUpstreamHeaders } from './bot-tool-relay-upstream'

const MAX_INITIALIZE_CAPTURE_BYTES = 64 * 1024

export type RelayResponseObserver = {
  shouldInspectToolCall: (toolName: string) => boolean
  onInitializeResult?: (protocolVersion: string) => void
  onToolsList: (tools: readonly unknown[], paginated: boolean) => void
  onToolCallResult: (toolName: string, args: unknown, result: unknown) => void
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

async function streamObservedJsonResponse(
  res: ServerResponse,
  upstream: Response,
  maxBytes: number,
  signal: AbortSignal,
  onParsed: (parsed: unknown) => void
): Promise<void> {
  const reader = upstream.body!.getReader()
  const declared = Number(upstream.headers.get('content-length') ?? Number.NaN)
  let abandoned = Number.isFinite(declared) && declared > maxBytes
  const chunks: Buffer[] = []
  let size = 0
  writeUpstreamHeaders(res, upstream)
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      if (!abandoned) {
        if (size + chunk.length <= maxBytes) {
          chunks.push(Buffer.from(chunk))
          size += chunk.length
        } else {
          abandoned = true
          chunks.length = 0
          size = 0
        }
      }
      await writeChunk(res, chunk, signal)
    }
    if (!abandoned && size > 0) {
      try {
        const raw = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, size)
        onParsed(JSON.parse(raw.toString('utf8')))
      } catch {
        // Malformed JSON is ignored for observation; unmodified bytes already streamed.
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    chunks.length = 0
  }
  res.end()
}

async function streamObservedSseResponse(
  res: ServerResponse,
  upstream: Response,
  ids: ReadonlySet<string | number>,
  maxBytes: number,
  signal: AbortSignal,
  onMatched: (parsed: unknown, matched: ReadonlySet<string | number>) => void
): Promise<void> {
  const reader = upstream.body!.getReader()
  const remainingIds = new Set(ids)
  const eventChunks: Buffer[] = []
  let eventSize = 0
  let skippingOversized = false
  let oversizedHead: Buffer = Buffer.alloc(0)
  let oversizedTail: Buffer = Buffer.alloc(0)
  let isFirstEvent = true
  const scanState: SseScanState = { afterCr: false, lineEnded: false, pendingTrailingLf: false }
  const flushEvent = async (raw: Buffer): Promise<void> => {
    const parsed = remainingIds.size > 0 ? parseSseEventJson(raw, isFirstEvent) : null
    isFirstEvent = false
    if (parsed !== null) {
      const matched = takeMatchedResponseIds(parsed, remainingIds)
      if (matched.size > 0) {
        onMatched(parsed, matched)
      }
    }
    await writeChunk(res, raw, signal)
  }
  const flushOversizedStart = async (tail: Buffer): Promise<void> => {
    const parts = eventChunks.splice(0)
    eventSize = 0
    oversizedHead = Buffer.from(
      (parts.length > 0 ? Buffer.concat(parts) : tail).subarray(0, OVERSIZED_SAMPLE_BYTES)
    )
    oversizedTail = appendSampleTail(Buffer.alloc(0), tail)
    for (const part of parts) {
      await writeChunk(res, part, signal)
    }
    await writeChunk(res, tail, signal)
  }
  const finishOversized = (): void => {
    retireSampledRpcIds(
      [oversizedHead.toString('utf8'), oversizedTail.toString('utf8')],
      remainingIds
    )
    oversizedHead = Buffer.alloc(0)
    oversizedTail = Buffer.alloc(0)
  }
  writeUpstreamHeaders(res, upstream)
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      let cursor = await writeSplitTrailingLf(res, chunk, scanState, signal, false)
      while (cursor < chunk.length) {
        if (remainingIds.size === 0 && eventSize === 0 && !skippingOversized) {
          await writeChunk(res, cursor === 0 ? chunk : chunk.subarray(cursor), signal)
          break
        }
        const boundaryEnd = findNextSseEventEnd(chunk, cursor, scanState)
        if (boundaryEnd === -1) {
          const tail = chunk.subarray(cursor)
          if (skippingOversized) {
            oversizedTail = appendSampleTail(oversizedTail, tail)
            await writeChunk(res, tail, signal)
          } else if (eventSize + tail.length <= maxBytes) {
            eventChunks.push(Buffer.from(tail))
            eventSize += tail.length
          } else {
            skippingOversized = true
            isFirstEvent = false
            await flushOversizedStart(tail)
          }
          break
        }
        const segment = chunk.subarray(cursor, boundaryEnd)
        cursor = boundaryEnd
        if (skippingOversized) {
          skippingOversized = false
          oversizedTail = appendSampleTail(oversizedTail, segment)
          finishOversized()
          await writeChunk(res, segment, signal)
        } else if (eventSize + segment.length > maxBytes) {
          isFirstEvent = false
          await flushOversizedStart(segment)
          finishOversized()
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
    if (!skippingOversized && eventChunks.length > 0) {
      const tail = Buffer.concat(eventChunks.splice(0), eventSize)
      eventSize = 0
      await flushEvent(tail)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    eventChunks.length = 0
  }
  res.end()
}

export async function streamObservedRelayResponse(input: {
  res: ServerResponse
  upstream: Response
  isJson: boolean
  parsedBody: unknown
  listIds: ReadonlySet<string | number>
  listRequests: ReadonlyMap<string | number, { paginated: boolean }>
  observer: RelayResponseObserver
  signal: AbortSignal
}): Promise<void> {
  const { res, upstream, isJson, parsedBody, listIds, listRequests, observer, signal } = input
  const callRequests = new Map<string | number, { name: string; arguments: unknown }>()
  for (const [id, call] of extractToolsCallRequests(parsedBody)) {
    if (observer.shouldInspectToolCall(call.name)) {
      callRequests.set(id, call)
    }
  }
  const initIds = new Set<string | number>()
  if (observer.onInitializeResult) {
    for (const entry of Array.isArray(parsedBody) ? parsedBody : [parsedBody]) {
      if (
        isRecord(entry) &&
        entry.method === 'initialize' &&
        Object.hasOwn(entry, 'id') &&
        (typeof entry.id === 'string' || typeof entry.id === 'number')
      ) {
        initIds.add(entry.id)
      }
    }
  }
  const allIds = new Set<string | number>([...listIds, ...callRequests.keys(), ...initIds])
  if (allIds.size === 0) {
    await streamUpstreamResponse(res, upstream, signal)
    return
  }
  const handleObserved = (parsed: unknown, matched: ReadonlySet<string | number>): void => {
    if (listRequests.size > 0) {
      observeToolsListResponses(parsed, matched, listRequests, observer)
    }
    if (callRequests.size > 0) {
      observeToolCallResponses(parsed, matched, callRequests, observer)
    }
    if (initIds.size > 0 && observer.onInitializeResult) {
      const version = extractInitializeProtocolVersion(parsed)
      if (version) {
        observer.onInitializeResult(version)
      }
    }
  }
  const maxBytes =
    callRequests.size > 0
      ? MCP_APP_MAX_SNAPSHOT_BYTES
      : listIds.size > 0
        ? MAX_NORMALIZED_BODY_BYTES
        : MAX_INITIALIZE_CAPTURE_BYTES
  await (isJson
    ? streamObservedJsonResponse(res, upstream, maxBytes, signal, (parsed) =>
        handleObserved(parsed, allIds)
      )
    : streamObservedSseResponse(res, upstream, allIds, maxBytes, signal, handleObserved))
}
