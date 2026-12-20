import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { readCodexNonUserOrigin } from '../../../ai-vault/scanners/codex/session-scanner-codex-non-user-origin'
import {
  openTranscriptReadStream,
  readTranscriptSlice
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  isZstdTranscriptPath,
  readZstdTranscriptSlice,
  zstdTranscriptStream
} from '../../../native-chat/transcript-streaming/transcript-zstd-decompression'
import { splitTranscriptStreamLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'
import type { WslTranscriptFsTaskPriority } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-gate'

const ROLLOUT_READ_LIMIT = 64 * 1024

async function readCodexRolloutFirstLine(
  filePath: string,
  signal?: AbortSignal,
  priority: WslTranscriptFsTaskPriority = 'exact'
): Promise<string | null> {
  let head: Buffer
  try {
    // Indexed continuations may put the thread ID after long instructions. Keep bulk probes small.
    if (priority === 'exact') {
      const raw = openTranscriptReadStream(filePath, {}, priority, signal)
      const stream = isZstdTranscriptPath(filePath) ? zstdTranscriptStream(raw) : raw
      try {
        for await (const { line } of splitTranscriptStreamLines(stream, 16 * 1024 * 1024)) {
          signal?.throwIfAborted()
          return line.trim() || null
        }
        return null
      } finally {
        stream.destroy()
        raw.destroy()
      }
    }
    // The transcript gate bounds stalled WSL reads; missing or pruned rollouts cannot abort a scan (#15453).
    head = isZstdTranscriptPath(filePath)
      ? await readZstdTranscriptSlice(
          zstdTranscriptStream(openTranscriptReadStream(filePath, {}, priority, signal)),
          ROLLOUT_READ_LIMIT
        )
      : await readTranscriptSlice(filePath, 0, ROLLOUT_READ_LIMIT, priority, signal)
  } catch (error) {
    // Preserve cancellation instead of treating it as an unreadable rollout.
    if (signal?.aborted) {
      throw error
    }
    return null
  }
  const firstLine = head.toString('utf8').split(/\r?\n/, 1)[0]?.trim()
  return firstLine || null
}

/** Interactive resume uses exact priority; bulk AI Vault scans must not starve it. */
export async function readCodexRolloutSessionMetaId(
  filePath: string,
  signal?: AbortSignal,
  priority: WslTranscriptFsTaskPriority = 'exact'
): Promise<string | null> {
  return sessionMetaId(await readCodexRolloutFirstLine(filePath, signal, priority))
}

/** The thread a rollout belongs to and, for a continuation, where the file before it was cut. */
export async function readCodexRolloutLineage(
  filePath: string,
  signal?: AbortSignal
): Promise<{ threadId: string; base?: { rolloutId: string; endOffset: number } } | null> {
  const firstLine = await readCodexRolloutFirstLine(filePath, signal)
  const threadId = sessionMetaId(firstLine)?.toLowerCase()
  if (!firstLine || !threadId) {
    return null
  }
  const parsed: unknown = JSON.parse(firstLine)
  const base = asRecord(asRecord(asRecord(parsed)?.payload)?.history_base)
  const rolloutId = base?.thread_id
  const endOffset = base?.end_byte_offset
  return typeof rolloutId === 'string' &&
    typeof endOffset === 'number' &&
    Number.isSafeInteger(endOffset) &&
    endOffset > 0
    ? { threadId, base: { rolloutId: rolloutId.toLowerCase(), endOffset } }
    : { threadId }
}

function sessionMetaId(firstLine: string | null): string | null {
  if (!firstLine) {
    return null
  }
  try {
    const record = JSON.parse(firstLine) as {
      type?: unknown
      id?: unknown
      session_id?: unknown
      thread_id?: unknown
      payload?: { id?: unknown; session_id?: unknown; thread_id?: unknown }
    }
    if (record.type !== 'session_meta') {
      return null
    }
    const id =
      record.payload?.id ??
      record.payload?.session_id ??
      record.payload?.thread_id ??
      record.id ??
      record.session_id ??
      record.thread_id
    return typeof id === 'string' && id.length > 0 ? id : null
  } catch {
    return null
  }
}

export type CodexRolloutInternalSourceCheck = 'internal' | 'other' | 'missing'

/** Classifies a rollout head without forcing callers to probe fallback paths when the file exists. */
export async function checkCodexInternalSourceRollout(
  filePath: string,
  signal?: AbortSignal,
  priority: WslTranscriptFsTaskPriority = 'scan'
): Promise<CodexRolloutInternalSourceCheck> {
  const firstLine = await readCodexRolloutFirstLine(filePath, signal, priority)
  if (!firstLine) {
    return 'missing'
  }
  if (!firstLine.includes('"internal"') && !firstLine.includes('\\u')) {
    return 'other'
  }
  try {
    const parsed: unknown = JSON.parse(firstLine)
    const record = asRecord(parsed)
    if (record?.type !== 'session_meta') {
      return 'other'
    }
    const payload = asRecord(record.payload)
    return payload !== null && readCodexNonUserOrigin(payload)?.source === 'internal'
      ? 'internal'
      : 'other'
  } catch {
    return 'other'
  }
}

/** True only when the rollout's session_meta classifies its source as `internal`. */
export async function isCodexInternalSourceRollout(
  filePath: string,
  signal?: AbortSignal,
  priority: WslTranscriptFsTaskPriority = 'scan'
): Promise<boolean> {
  return (await checkCodexInternalSourceRollout(filePath, signal, priority)) === 'internal'
}
