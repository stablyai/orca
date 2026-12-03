// Normalizes MCP `tools/list` JSON and SSE responses for Antigravity/Gemini sessions on the relay,
// including SSE streams resumed via GET with Last-Event-ID.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { normalizeGeminiToolsListJsonRpcMessage } from '../../../shared/mcp/mcp-tool-schema-normalization'
import { header } from './bot-tool-relay-requests'
import {
  streamNormalizedSseResponse,
  writeWithBackpressure,
  type NormalizationBudget
} from './bot-tool-relay-sse-normalization'
import { streamUpstreamResponse, upstreamResponseHeaders } from './bot-tool-relay-upstream'

const MAX_NORMALIZED_BYTES = 8 * 1024 * 1024
const MAX_AGGREGATE_NORMALIZED_BYTES = 32 * 1024 * 1024
const MAX_PENDING_IDS_PER_SESSION = 64

const isJsonRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

class ByteBudget implements NormalizationBudget {
  readonly maxPerResponse = MAX_NORMALIZED_BYTES
  private used = 0

  reserve(bytes: number): boolean {
    if (this.used + bytes > MAX_AGGREGATE_NORMALIZED_BYTES) {
      return false
    }
    this.used += bytes
    return true
  }

  release(bytes: number): void {
    this.used = Math.max(0, this.used - bytes)
  }
}

/** Tracks in-flight `tools/list` request ids and aggregate buffering budget across relay calls. */
export class PendingToolsListIds {
  private readonly bySession = new BoundedMap<string, Set<string | number>>({ maxEntries: 1_000 })
  private readonly budget = new ByteBudget()

  remember(sessionKey: string, ids: ReadonlySet<string | number>): void {
    const existing = this.bySession.get(sessionKey) ?? new Set<string | number>()
    for (const id of ids) {
      existing.add(id)
      if (existing.size > MAX_PENDING_IDS_PER_SESSION) {
        const oldest = existing.values().next().value
        if (oldest !== undefined) {
          existing.delete(oldest)
        }
      }
    }
    this.bySession.set(sessionKey, existing)
  }

  idsFor(sessionKey: string): ReadonlySet<string | number> | undefined {
    const ids = this.bySession.get(sessionKey)
    return ids && ids.size > 0 ? ids : undefined
  }

  consumeAll(sessionKey: string, ids: ReadonlySet<string | number>): void {
    const stored = this.bySession.get(sessionKey)
    if (!stored) {
      return
    }
    for (const id of ids) {
      stored.delete(id)
    }
    if (stored.size === 0) {
      this.bySession.delete(sessionKey)
    }
  }

  deleteSession(sessionKey: string): void {
    this.bySession.delete(sessionKey)
  }

  deletePrefix(prefix: string): void {
    for (const key of this.bySession.keys()) {
      if (key.startsWith(prefix)) {
        this.bySession.delete(key)
      }
    }
  }

  clear(): void {
    this.bySession.clear()
  }

  /** Streams an upstream response, normalizing `tools/list` schemas (and resumed SSE replays) when requested. */
  async stream(
    req: IncomingMessage,
    res: ServerResponse,
    upstream: Response,
    body: Buffer | undefined,
    sessionKey: string,
    normalize: boolean,
    signal: AbortSignal
  ): Promise<void> {
    if (!normalize || !upstream.ok || !upstream.body) {
      await streamUpstreamResponse(res, upstream, signal)
      return
    }
    let listIds: ReadonlySet<string | number> | null = null
    if (req.method === 'POST') {
      listIds = toolsListRequestIds(body)
      if (listIds) {
        this.remember(sessionKey, listIds)
      }
    } else if (req.method === 'GET' && header(req, 'last-event-id') !== undefined) {
      listIds = this.idsFor(sessionKey) ?? null
    }
    const mediaType = (upstream.headers.get('content-type') ?? '')
      .split(';', 1)[0]
      ?.trim()
      .toLowerCase()
    const matched = new Set<string | number>()
    const onMatchedId = (id: string | number): void => {
      matched.add(id)
    }
    if (listIds && mediaType === 'application/json') {
      await streamNormalizedJsonResponse(res, upstream, listIds, this.budget, signal, onMatchedId)
    } else if (listIds && mediaType === 'text/event-stream') {
      await streamNormalizedSseResponse(res, upstream, listIds, this.budget, signal, onMatchedId)
    } else {
      await streamUpstreamResponse(res, upstream, signal)
      return
    }
    // Only clear pending IDs once the response finishes cleanly so mid-write disconnects can still replay.
    if (matched.size > 0 && res.writableFinished && !signal.aborted) {
      this.consumeAll(sessionKey, matched)
    }
  }
}

/** Extracts JSON-RPC request ids for `tools/list` calls in a POST body; null when none are present. */
export function toolsListRequestIds(body: Buffer | undefined): Set<string | number> | null {
  if (!body || !body.includes('tools/list')) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(body.toString('utf8'))
  } catch {
    return null
  }
  const ids = new Set<string | number>()
  for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
    if (!isJsonRecord(item)) {
      continue
    }
    if (
      item.method === 'tools/list' &&
      (typeof item.id === 'string' || typeof item.id === 'number')
    ) {
      ids.add(item.id)
    }
  }
  return ids.size > 0 ? ids : null
}

async function streamNormalizedJsonResponse(
  res: ServerResponse,
  upstream: Response,
  listIds: ReadonlySet<string | number>,
  budget: NormalizationBudget,
  signal: AbortSignal,
  onMatchedId: (id: string | number) => void
): Promise<void> {
  const reader = upstream.body!.getReader()
  const chunks: Uint8Array[] = []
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
      if (
        reserved + value.byteLength > budget.maxPerResponse ||
        !budget.reserve(value.byteLength)
      ) {
        passthrough = true
        budget.release(reserved)
        reserved = 0
        res.writeHead(upstream.status, upstreamResponseHeaders(upstream))
        res.flushHeaders()
        for (const buffered of chunks.splice(0)) {
          await writeWithBackpressure(res, buffered, signal)
        }
        await writeWithBackpressure(res, value, signal)
        continue
      }
      reserved += value.byteLength
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    budget.release(reserved)
  }
  if (passthrough) {
    res.end()
    return
  }
  const raw = Buffer.concat(chunks)
  let output: Buffer | Uint8Array = raw
  if (raw.includes('"result"') || raw.includes('"error"')) {
    try {
      const parsed: unknown = JSON.parse(raw.toString('utf8'))
      const normalized = normalizeGeminiToolsListJsonRpcMessage(parsed, listIds, onMatchedId)
      if (normalized.changed) {
        output = Buffer.from(JSON.stringify(normalized.message), 'utf8')
      }
    } catch {
      // Leave invalid JSON untouched for the agent to report as-is.
    }
  }
  res.writeHead(upstream.status, upstreamResponseHeaders(upstream))
  res.end(output)
}
