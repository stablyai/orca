import type { Stats } from 'node:fs'
import { basename } from 'node:path'
import {
  readTranscriptSlice,
  wslGatedLstat
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import type { SessionParseResumePoint } from '../../parse-cache/session-parse-cache-store'
import { noteTranscriptSourceFailure } from '../../parsing/session-scanner-jsonl-reader'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { FileWithMtime } from '../../session-scanner-types'

const NEWLINE_BYTE = 0x0a

export async function validateChunkSeriesResume(
  chunkPaths: readonly string[],
  file: FileWithMtime,
  resume: SessionParseResumePoint | null,
  signal?: AbortSignal
): Promise<{ startChunkIndex: number; tailChunkStat: Stats } | null> {
  const saved = resume?.chunkSeries
  if (
    !resume ||
    !saved ||
    saved.chunks.length === 0 ||
    typeof file.sizeBytes !== 'number' ||
    file.sizeBytes < resume.byteOffset ||
    file.mtimeMs < resume.mtimeMs ||
    (file.mtimeMs !== resume.mtimeMs &&
      file.sizeBytes <= (resume.sizeBytes ?? resume.byteOffset)) ||
    chunkPaths.length < saved.chunks.length
  ) {
    return null
  }
  for (let index = 0; index < saved.chunks.length; index++) {
    if (basename(chunkPaths[index]) !== saved.chunks[index].name) {
      return null
    }
  }

  const lastIndex = saved.chunks.length - 1
  const savedTail = saved.chunks[lastIndex]
  const tailStat = await lstatChunkForResume(chunkPaths[lastIndex], signal)
  if (
    !tailStat?.isFile() ||
    tailStat.dev !== savedTail.dev ||
    tailStat.ino !== savedTail.ino ||
    tailStat.size < saved.tailOffset ||
    tailStat.mtimeMs < savedTail.mtimeMs ||
    (tailStat.mtimeMs !== savedTail.mtimeMs && tailStat.size <= savedTail.size)
  ) {
    return null
  }

  for (let index = 0; index < lastIndex; index++) {
    throwIfAiVaultScanCancelled(signal)
    const prev = saved.chunks[index]
    const stat = await lstatChunkForResume(chunkPaths[index], signal)
    if (
      !stat?.isFile() ||
      stat.size !== prev.size ||
      stat.mtimeMs !== prev.mtimeMs ||
      stat.dev !== prev.dev ||
      stat.ino !== prev.ino
    ) {
      return null
    }
  }

  if (
    saved.tailOffset > 0 &&
    !(await endsWithNewlineAt(chunkPaths[lastIndex], saved.tailOffset, signal))
  ) {
    return null
  }

  return { startChunkIndex: lastIndex, tailChunkStat: tailStat }
}

async function lstatChunkForResume(path: string, signal?: AbortSignal): Promise<Stats | null> {
  try {
    return await wslGatedLstat(path, 'scan', signal)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (error instanceof WslTranscriptFsError) {
      noteTranscriptSourceFailure(error)
      throw error
    }
    return null
  }
}

export async function lstatChunkOrFail(path: string, signal?: AbortSignal): Promise<Stats> {
  try {
    return await wslGatedLstat(path, 'scan', signal)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    noteTranscriptSourceFailure(error)
    throw error
  }
}

async function endsWithNewlineAt(
  path: string,
  offset: number,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    const slice = await waitForAiVaultScan(
      readTranscriptSlice(path, offset - 1, 1, 'scan', signal),
      signal
    )
    return slice.length === 1 && slice[0] === NEWLINE_BYTE
  } catch (error) {
    noteTranscriptSourceFailure(error)
    throw error
  }
}

export function localChunkPrefixOffsets(
  prefixOffsets: ReadonlySet<number>,
  chunkBaseOffset: number,
  chunkStartOffset: number
): Set<number> | undefined {
  const local = new Set<number>()
  for (const target of prefixOffsets) {
    if (target > chunkBaseOffset + chunkStartOffset) {
      local.add(target - chunkBaseOffset)
    }
  }
  return local.size > 0 ? local : undefined
}
