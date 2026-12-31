import { open, stat } from 'node:fs/promises'
import { z } from 'zod'
import { DSH_JOB_REGISTERED_METHOD, DSH_JOB_SETTLED_METHOD } from '#shared/dsh-background-job-state'
import { parseDshCompletionNoticeText } from '#shared/dsh-background-jobs'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { decodeDshTranscriptEvent } from './dsh-session-transcript'

const MAX_READ_BYTES = 256 * 1024
const MAX_LINE_BYTES = 2 * 1024 * 1024

export type ByteLineCursor = {
  offset: number
  skippingOversizedLine: boolean
}

type ObservedDshEvent = {
  method: string
  params: unknown
}

const bridgeDetachedEventSchema = lazyZodSchema(() =>
  z.object({
    type: z.literal('detached'),
    job: z.object({
      id: z.string().trim().min(1),
      owner: z.string().trim().min(1).optional(),
      kind: z.string().trim().min(1).optional(),
      label: z.string().optional(),
      description: z.string().optional(),
      status: z.string().optional(),
      startedAt: z.number().finite().nonnegative().optional(),
      spillPaths: z.array(z.string()).optional()
    })
  })
)

export function createByteLineCursor(offset = 0): ByteLineCursor {
  return { offset, skippingOversizedLine: false }
}

/**
 * Reads complete `\n`-terminated UTF-8 lines in `[cursor.offset, endOffset)` without decoding partial
 * multibyte characters or advancing `cursor.offset` past lines skipped due to `isSuspended()`.
 */
export async function readByteLinesRange(input: {
  filePath: string
  endOffset: number
  cursor: ByteLineCursor
  isSuspended: () => boolean
  onLine: (line: string) => boolean
}): Promise<{ emitted: boolean; reachedEnd: boolean }> {
  const { filePath, endOffset, cursor, isSuspended, onLine } = input
  if (isSuspended()) {
    return { emitted: false, reachedEnd: false }
  }
  if (endOffset <= cursor.offset) {
    if (endOffset < cursor.offset) {
      cursor.offset = 0
      cursor.skippingOversizedLine = false
    }
    return { emitted: false, reachedEnd: true }
  }
  const handle = await open(filePath, 'r')
  let emitted = false
  let readPos = cursor.offset
  let pendingChunks: Buffer[] = []
  let pendingBytes = 0
  let skipping = cursor.skippingOversizedLine
  try {
    if (isSuspended()) {
      return { emitted: false, reachedEnd: false }
    }
    while (readPos < endOffset && !isSuspended()) {
      const chunkLen = Math.min(MAX_READ_BYTES, endOffset - readPos)
      const buffer = Buffer.allocUnsafe(chunkLen)
      const { bytesRead } = await handle.read(buffer, 0, chunkLen, readPos)
      if (bytesRead <= 0) {
        return { emitted, reachedEnd: true }
      }
      if (isSuspended()) {
        return { emitted, reachedEnd: false }
      }
      const chunk = buffer.subarray(0, bytesRead)
      const chunkFileStart = readPos
      readPos += bytesRead
      let sliceStart = 0
      while (sliceStart < bytesRead) {
        if (isSuspended()) {
          return { emitted, reachedEnd: false }
        }
        const nl = chunk.indexOf(0x0a, sliceStart)
        if (nl === -1) {
          const tailLen = bytesRead - sliceStart
          if (!skipping) {
            if (pendingBytes + tailLen > MAX_LINE_BYTES) {
              skipping = true
              pendingChunks = []
              pendingBytes = 0
            } else {
              pendingChunks.push(Buffer.from(chunk.subarray(sliceStart, bytesRead)))
              pendingBytes += tailLen
            }
          }
          if (skipping) {
            cursor.offset = chunkFileStart + bytesRead
            cursor.skippingOversizedLine = true
          }
          break
        }
        const nextFileOffset = chunkFileStart + nl + 1
        if (skipping) {
          skipping = false
          cursor.skippingOversizedLine = false
          cursor.offset = nextFileOffset
          sliceStart = nl + 1
          continue
        }
        const partLen = nl - sliceStart
        if (pendingBytes + partLen > MAX_LINE_BYTES) {
          pendingChunks = []
          pendingBytes = 0
          cursor.offset = nextFileOffset
          sliceStart = nl + 1
          continue
        }
        const rawLine =
          pendingChunks.length === 0
            ? chunk.subarray(sliceStart, nl)
            : Buffer.concat([...pendingChunks, chunk.subarray(sliceStart, nl)])
        pendingChunks = []
        pendingBytes = 0
        const trimmed = rawLine.toString('utf8').trim()
        // Advance past this line before emitting so synchronous pause() inside onLine
        // halts on the very next iteration without re-emitting it or dropping later lines.
        cursor.offset = nextFileOffset
        sliceStart = nl + 1
        if (trimmed && onLine(trimmed)) {
          emitted = true
        }
      }
    }
    return { emitted, reachedEnd: readPos >= endOffset && !isSuspended() }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

export function decodeObservedDshSessionEvent(
  line: string,
  now: () => number,
  allowJobId?: (jobId: string) => boolean
): ObservedDshEvent | null {
  const decoded = decodeDshTranscriptEvent(line, 'dsh-job-observer')
  if (!decoded) {
    return null
  }
  if (decoded.kind === 'job-settled') {
    if (allowJobId && !allowJobId(decoded.jobId)) {
      return null
    }
    return {
      method: DSH_JOB_SETTLED_METHOD,
      params: {
        jobId: decoded.jobId,
        ...(decoded.jobKind ? { kind: decoded.jobKind } : {}),
        ...(decoded.label ? { label: decoded.label } : {}),
        status: decoded.status,
        ...(decoded.detail ? { detail: decoded.detail } : {}),
        ...(decoded.startedAt === null ? {} : { startedAt: decoded.startedAt }),
        ...(decoded.finishedAt === null ? {} : { finishedAt: decoded.finishedAt }),
        knownOnly: true
      }
    }
  }
  if (decoded.kind === 'job-notice') {
    const noticed = parseDshCompletionNoticeText(decoded.text, decoded.timestamp ?? now())
    if (!noticed || (allowJobId && !allowJobId(noticed.taskId))) {
      return null
    }
    return {
      method: DSH_JOB_SETTLED_METHOD,
      params: {
        jobId: noticed.taskId,
        ...(noticed.kind ? { kind: noticed.kind } : {}),
        ...(noticed.fallbackLabel ? { label: noticed.fallbackLabel } : {}),
        status:
          noticed.state === 'idle'
            ? 'killed'
            : noticed.state === 'blocked'
              ? 'failed'
              : noticed.state === 'done'
                ? 'completed'
                : 'running',
        ...(noticed.summary ? { summary: noticed.summary } : {}),
        ...(noticed.error ? { error: noticed.error } : {}),
        ...(noticed.outputFile ? { outputFile: noticed.outputFile } : {}),
        ...(noticed.settledAt === undefined ? {} : { finishedAt: noticed.settledAt }),
        knownOnly: true
      }
    }
  }
  return null
}

function decodeObservedDshBridgeEvent(
  line: string,
  providerSessionId: string
): ObservedDshEvent | null {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(line)
  } catch {
    return null
  }
  const parsed = bridgeDetachedEventSchema.safeParse(parsedJson)
  if (!parsed.success) {
    return null
  }
  const { job } = parsed.data
  if (job.owner !== undefined && job.owner !== providerSessionId) {
    return null
  }
  return {
    method: DSH_JOB_REGISTERED_METHOD,
    params: {
      jobId: job.id,
      ...(job.kind ? { kind: job.kind } : {}),
      ...(job.label !== undefined ? { label: job.label } : {}),
      ...(job.description !== undefined ? { description: job.description } : {}),
      status: job.status ?? 'running',
      ...(job.startedAt !== undefined ? { startedAt: job.startedAt } : {}),
      ...(job.spillPaths && job.spillPaths.length > 0 ? { spillPaths: job.spillPaths } : {})
    }
  }
}

export function seedReopenLogOffset(
  resolveLogPath: () => Promise<string | null>,
  onSeeded: (path: string, size: number) => void,
  canSeed: () => boolean
): void {
  void resolveLogPath()
    .then(async (path) => {
      if (!path || path.endsWith('.zstd') || !canSeed()) {
        return
      }
      const info = await stat(path).catch(() => null)
      if (info?.isFile() && canSeed()) {
        onSeeded(path, info.size)
      }
    })
    .catch(() => undefined)
}

export function seedReopenBridgeOffset(
  eventsPath: string | null,
  onSeeded: (size: number) => void,
  canSeed: () => boolean
): void {
  if (!eventsPath) {
    return
  }
  void stat(eventsPath)
    .then((info) => {
      if (info.isFile() && canSeed()) {
        onSeeded(info.size)
      }
    })
    .catch(() => undefined)
}

export async function pollDshBridgeEventsFile(params: {
  eventsPath: string
  providerSessionId: string
  bridgeCursor: ByteLineCursor
  initializedBridgeOffset: boolean
  onInitializedOffset: (size: number) => void
  isSuspended: () => boolean
  emit: (method: string, payload: unknown) => void
  onEmitted: () => void
}): Promise<boolean> {
  const {
    eventsPath,
    providerSessionId,
    bridgeCursor,
    initializedBridgeOffset,
    onInitializedOffset,
    isSuspended,
    emit,
    onEmitted
  } = params
  const info = await stat(eventsPath).catch(() => null)
  if (isSuspended() || !info || !info.isFile()) {
    return false
  }
  if (!initializedBridgeOffset) {
    onInitializedOffset(info.size)
    return false
  }
  const result = await readByteLinesRange({
    filePath: eventsPath,
    endOffset: info.size,
    cursor: bridgeCursor,
    isSuspended,
    onLine: (line) => {
      const event = decodeObservedDshBridgeEvent(line, providerSessionId)
      if (!event || isSuspended()) {
        return false
      }
      emit(event.method, event.params)
      return true
    }
  }).catch(() => ({ emitted: false, reachedEnd: false }))
  if (result.emitted) {
    onEmitted()
  }
  return result.emitted
}
