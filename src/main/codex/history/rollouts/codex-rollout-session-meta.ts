import {
  openTranscriptReadStream,
  readTranscriptSlice
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  isZstdTranscriptPath,
  readZstdTranscriptSlice,
  zstdTranscriptStream
} from '../../../native-chat/transcript-streaming/transcript-zstd-decompression'
import type { WslTranscriptFsTaskPriority } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-gate'
import { splitTranscriptStreamLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'

const ROLLOUT_READ_LIMIT = 64 * 1024
const MAX_METADATA_RECORD_BYTES = 16 * 1024 * 1024

/** Interactive resume uses exact priority; bulk AI Vault scans must not starve it. */
export async function readCodexRolloutSessionMetaId(
  filePath: string,
  signal?: AbortSignal,
  priority: WslTranscriptFsTaskPriority = 'exact'
): Promise<string | null> {
  let firstLine: string
  try {
    // The transcript gate bounds stalled WSL reads; missing or pruned rollouts cannot abort a scan (#15453).
    firstLine = await readFirstRolloutRecord(filePath, priority, signal)
  } catch (error) {
    // Preserve cancellation instead of treating it as an unreadable rollout.
    if (signal?.aborted) {
      throw error
    }
    return null
  }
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

async function readFirstRolloutRecord(
  filePath: string,
  priority: WslTranscriptFsTaskPriority,
  signal?: AbortSignal
): Promise<string> {
  const compressed = isZstdTranscriptPath(filePath)
  const open = () => {
    const stream = openTranscriptReadStream(filePath, {}, priority, signal)
    return compressed ? zstdTranscriptStream(stream) : stream
  }
  const head = compressed
    ? await readZstdTranscriptSlice(open(), ROLLOUT_READ_LIMIT)
    : await readTranscriptSlice(filePath, 0, ROLLOUT_READ_LIMIT, priority, signal)
  if (priority !== 'exact' || head.includes(10) || head.length < ROLLOUT_READ_LIMIT) {
    return head.toString('utf8').split(/\r?\n/, 1)[0]?.trim() ?? ''
  }
  // Long instructions can be part of a valid metadata record.
  const stream = open()
  try {
    for await (const record of splitTranscriptStreamLines(stream, MAX_METADATA_RECORD_BYTES)) {
      return record.line.trim()
    }
  } finally {
    stream.destroy()
  }
  return ''
}
