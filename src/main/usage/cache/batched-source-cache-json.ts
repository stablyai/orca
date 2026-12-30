import { createJsonTokenReader } from '#shared/json-stream/json-token-reader'
import { JsonAssembler } from '#shared/json-stream/streaming-json-assembler'
import type { UsageSourceCacheRef } from './usage-source-cache-file'

const BATCH_CHARS = 64 * 1024
const MAX_BATCH_CHARS = 512 * 1024
const NEXT_SOURCE = '},{"path":'

function appendBatch(sources: unknown[], text: string): boolean {
  // Overcount even inside strings to respect DEFAULT_JSON_MAX_DEPTH (1024).
  let containers = 2
  for (const opener of ['{', '[']) {
    for (let i = text.indexOf(opener); i >= 0; i = text.indexOf(opener, i + 1)) {
      if (++containers > 1024) {
        return false
      }
    }
  }

  let batch: unknown[]
  try {
    batch = JSON.parse(`[${text}]`)
  } catch {
    // A nested path field can look like a record boundary.
    return false
  }
  for (const source of batch) {
    sources.push(source)
  }
  return true
}

export async function parseBatchedSourceCacheJson<T>(
  chunks: AsyncIterable<string>,
  ref: Pick<UsageSourceCacheRef, 'schemaVersion' | 'worktreeFingerprint'>,
  getIntegrityHeader?: () => string | undefined
): Promise<T | null> {
  const assembler = new JsonAssembler<T>()
  const reader = createJsonTokenReader((token) => assembler.consume(token))
  let buffering = (ref.worktreeFingerprint?.length ?? 0) <= BATCH_CHARS
  let pending = ''
  let nextCheck = BATCH_CHARS
  let sources: unknown[] | undefined
  for await (const chunk of chunks) {
    if (!buffering) {
      reader.write(chunk)
      continue
    }
    for (let offset = 0; offset < chunk.length; offset += BATCH_CHARS) {
      pending += chunk.slice(offset, offset + BATCH_CHARS)
      if (pending.length < nextCheck) {
        continue
      }
      if (!sources) {
        const fingerprint = JSON.stringify(ref.worktreeFingerprint)
        const prefix = getIntegrityHeader ? getIntegrityHeader() : '{'
        const header =
          prefix &&
          `${prefix}"schemaVersion":${ref.schemaVersion},"worktreeFingerprint":${fingerprint},"sources":[`
        if (header && pending.startsWith(header)) {
          reader.write(header)
          pending = pending.slice(header.length)
          if (Array.isArray(assembler.current)) {
            sources = assembler.current
          }
        }
      }

      const boundary = pending.lastIndexOf(NEXT_SOURCE)
      if (sources && boundary === -1 && nextCheck < MAX_BATCH_CHARS) {
        nextCheck += BATCH_CHARS
        continue
      }
      // Keep the next object and footer in the stream so the parser must still validate EOF.
      if (
        sources &&
        boundary !== -1 &&
        boundary < MAX_BATCH_CHARS &&
        appendBatch(sources, pending.slice(0, boundary + 1))
      ) {
        pending = pending.slice(boundary + 2)
        nextCheck = BATCH_CHARS
      } else {
        buffering = false
        reader.write(pending)
        pending = ''
        reader.write(chunk.slice(offset + BATCH_CHARS))
        break
      }
    }
  }
  if (pending) {
    reader.write(pending)
  }
  reader.end()
  return assembler.current
}
