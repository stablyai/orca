import { basename, dirname, extname, join } from 'node:path'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import {
  openTranscriptReadStream,
  readTranscriptSlice,
  wslGatedLstat,
  wslGatedReaddir
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { splitTranscriptStreamLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'
import { isMissingTranscriptPathError } from '../../discovery/session-path-absence'
import { parseJsonObject } from '../../parsing/session-json-object'
import { MAX_SESSION_TRANSCRIPT_RECORD_BYTES } from '../../transcripts/session-transcript-record-budget'
import { asRecord } from '../../parsing/session-record-fields'
import type { FileWithMtime } from '../../session-scanner-types'
import { claudeProjectBuckets } from './claude-project-dir-encoding'

const CLAUDE_SESSION_UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const ARCHIVE_MARKER_BYTES = 4096
const LEGACY_NON_PROMPT = /^(?:<[a-z][\w-]*[\s>]|\[Request interrupted by user[^\]]*\])/

/**
 * Orca's journal keeps a row for an embedded Claude chat whose transcript the archive check hides.
 * Resolve that row's transcript under the Claude project roots and apply the same marker read, so
 * the fallback cannot restore an archived session in a capped, unlimited or scoped scan.
 */
export async function isClaudeJournalRowArchived(
  row: { nativeId: string | null; cwd: string | null },
  projectRootDirs: readonly string[],
  signal?: AbortSignal
): Promise<boolean> {
  if (!row.nativeId || !CLAUDE_SESSION_UUID.test(row.nativeId)) {
    return false
  }
  const fileName = `${row.nativeId}.jsonl`
  const verdictAt = async (bucket: string): Promise<'archived' | 'visible' | 'missing'> => {
    const path = join(bucket, fileName)
    try {
      const stats = await wslGatedLstat(path, 'scan', signal)
      if (!stats.isFile() || !(await wslGatedLstat(bucket, 'scan', signal)).isDirectory()) {
        return 'missing'
      }
      return (await isClaudeSessionArchived({ path }, signal)) ? 'archived' : 'visible'
    } catch (error) {
      return isMissingTranscriptPathError(error) || errnoCodeOrUnknown(error) === 'ENAMETOOLONG'
        ? 'missing'
        : 'visible'
    }
  }
  // A live or unreadable copy keeps the row visible even if another copy is archived.
  let archivedCopy = false
  const cwdBuckets = row.cwd ? claudeProjectBuckets(row.cwd) : null
  for (const rootDir of projectRootDirs) {
    for (const bucket of cwdBuckets ?? []) {
      const verdict = await verdictAt(join(rootDir, bucket))
      if (verdict === 'visible') {
        return false
      }
      archivedCopy ||= verdict === 'archived'
    }
    // A moved or copied transcript keeps its recorded cwd, so a live copy can sit in another
    // bucket. A visible row already returned above, so only unsettled rows list the root.
    try {
      const entries = await wslGatedReaddir(rootDir, 'scan', signal)
      for (const entry of entries) {
        if (!entry.isDirectory() || cwdBuckets?.has(entry.name)) {
          continue
        }
        const verdict = await verdictAt(join(rootDir, entry.name))
        if (verdict === 'visible') {
          return false
        }
        archivedCopy ||= verdict === 'archived'
      }
    } catch (error) {
      if (!isMissingTranscriptPathError(error)) {
        return false
      }
    }
  }
  return archivedCopy
}

export async function isClaudeSessionArchived(
  file: Pick<FileWithMtime, 'path' | 'sizeBytes'>,
  signal?: AbortSignal
): Promise<boolean> {
  const id = basename(file.path, extname(file.path))
  if (!CLAUDE_SESSION_UUID.test(id)) {
    return false
  }
  // Claude writes this beside the JSONL, so check anew even when the transcript stat was cached.
  const sidecar = join(dirname(file.path), id)
  const marker = join(sidecar, 'archived.json')
  try {
    const stats = await wslGatedLstat(marker, 'scan', signal)
    if (
      !stats.isFile() ||
      stats.size > ARCHIVE_MARKER_BYTES ||
      !(await wslGatedLstat(sidecar, 'scan', signal)).isDirectory()
    ) {
      return false
    }
    const bytes = isWslUncPath(marker)
      ? await readTranscriptSlice(marker, 0, ARCHIVE_MARKER_BYTES + 1, 'scan', signal)
      : (
          await readNodeFileWithinLimit(marker, ARCHIVE_MARKER_BYTES, {
            regularFileOnly: true,
            signal
          })
        ).buffer
    const archive = bytes.length <= ARCHIVE_MARKER_BYTES ? parseJsonObject(bytes.toString()) : null
    if (archive?.archived !== true || typeof archive.at !== 'string') {
      return false
    }
    const archivedAt = Date.parse(archive.at)
    return (
      Number.isFinite(archivedAt) && !(await hasLaterClaudePrompt(file.path, archivedAt, signal))
    )
  } catch {
    // Discovery handles cancellation when it consumes the file or batch.
    return false
  }
}

async function hasLaterClaudePrompt(
  path: string,
  archivedAt: number,
  signal?: AbortSignal
): Promise<boolean> {
  const input = openTranscriptReadStream(path, {}, 'scan', signal)
  try {
    // An oversized record leaves the session visible because it could contain a newer prompt.
    for await (const { line } of splitTranscriptStreamLines(
      input,
      MAX_SESSION_TRANSCRIPT_RECORD_BYTES
    )) {
      if (isLaterClaudePrompt(line, archivedAt)) {
        return true
      }
    }
    return false
  } finally {
    input.destroy()
  }
}

function isLaterClaudePrompt(line: string, archivedAt: number): boolean {
  if (!line.includes('"user"') && !line.includes('"queued_command"')) {
    return false
  }
  const row = parseJsonObject(line)
  if (
    typeof row?.timestamp !== 'string' ||
    !(Date.parse(row.timestamp) > archivedAt) ||
    row.isSidechain === true
  ) {
    return false
  }
  if (row.type === 'attachment') {
    const attachment = asRecord(row.attachment)
    return (
      attachment?.type === 'queued_command' &&
      attachment.isMeta !== true &&
      isClaudePrompt(attachment.prompt, attachment.origin)
    )
  }
  return (
    row.type === 'user' &&
    row.isMeta !== true &&
    row.isCompactSummary !== true &&
    row.isVirtual !== true &&
    row.isVisibleInTranscriptOnly !== true &&
    row.textNotTyped !== true &&
    row.handedOff !== true &&
    row.toolUseResult === undefined &&
    row.wakeupSource === undefined &&
    row.scheduledTaskId === undefined &&
    (row.turnOrigin === undefined || row.turnOrigin === 'human') &&
    isClaudePrompt(asRecord(row.message)?.content, row.origin)
  )
}

function isClaudePrompt(content: unknown, origin: unknown): boolean {
  if (origin !== undefined && asRecord(origin)?.kind !== 'human') {
    return false
  }
  const blocks =
    typeof content === 'string'
      ? [{ type: 'text', text: content }]
      : Array.isArray(content)
        ? content.map(asRecord)
        : []
  if (blocks.some((block) => block?.type === 'tool_result')) {
    return false
  }
  return blocks.some((block) => {
    if (block?.type === 'image' || block?.type === 'document') {
      return true
    }
    const text = block?.type === 'text' && typeof block.text === 'string' ? block.text.trim() : ''
    return (
      text !== '' &&
      (origin !== undefined
        ? !text.startsWith('<command-name>')
        : text.startsWith('<command-message>') ||
          text.startsWith('<bash-input>') ||
          !LEGACY_NON_PROMPT.test(text))
    )
  })
}
