// Normalized JSON response streaming for BotToolRelay `tools/list` (Antigravity schemas + MCP Apps observation).
import type { ServerResponse } from 'node:http'
import { normalizeMcpToolsListMessageAsync } from '../../../shared/mcp-servers/mcp-tools-list-jsonrpc'
import {
  createNormalizeByteBudget,
  INITIAL_CHUNKED_RESERVE_BYTES,
  MAX_NORMALIZED_BODY_BYTES,
  mayNeedSchemaNormalization,
  OUTPUT_EXPANSION_FACTOR,
  readNextChunk,
  withIoDeadline,
  writeChunk
} from './bot-tool-relay-normalize-budget'
import { writeUpstreamHeaders } from './bot-tool-relay-upstream'

export async function streamNormalizedJsonResponse(
  res: ServerResponse,
  upstream: Response,
  ids: ReadonlySet<string | number>,
  signal: AbortSignal,
  onParsed?: (parsed: unknown) => void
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
      const needsNormalize = mayNeedSchemaNormalization(raw)
      if (needsNormalize || onParsed) {
        try {
          const parsed: unknown = JSON.parse(raw.toString('utf8'))
          onParsed?.(parsed)
          if (needsNormalize) {
            const normalized = await normalizeMcpToolsListMessageAsync(parsed, ids, signal)
            if (normalized !== parsed) {
              payload = Buffer.from(JSON.stringify(normalized), 'utf8')
            }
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
