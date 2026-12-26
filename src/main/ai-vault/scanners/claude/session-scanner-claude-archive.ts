import type { Dirent } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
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

export const CLAUDE_SESSION_UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const ARCHIVE_MARKER_BYTES = 4096
const ARCHIVE_LOOKUP_CONCURRENCY = 4
const PROMPT_TAIL_BYTES = 64 * 1024
// Prompts sent through the Claude SDK, as Orca's own chats do, also unarchive a session.
const PROMPT_TURN_ORIGINS = new Set<unknown>([undefined, 'human', 'sdk', 'unknown'])
const LEGACY_NON_PROMPT = /^(?:<[a-z][\w-]*[\s>]|\[Request interrupted by user[^\]]*\])/

type ClaudeTranscriptFile = Pick<FileWithMtime, 'path' | 'mtimeMs' | 'sizeBytes'>

export type ClaudeArchiveFilter = {
  onDirectoryEntries: (dirPath: string, entries: readonly Dirent[]) => void
  excludeFile: (file: ClaudeTranscriptFile, signal?: AbortSignal) => Promise<boolean>
  /** Sessions whose every checked copy is archived; complete once all walks sharing the filter end. */
  archivedSessionIds: () => Set<string>
}

/** Hides archived transcripts from a walk; only sessions with a folder can hold a marker. */
export function claudeArchiveFilter(): ClaudeArchiveFilter {
  const archived = new Set<string>()
  const live = new Set<string>()
  const sessionDirs = new Set<string>()
  return {
    onDirectoryEntries: (dirPath, entries) => {
      for (const entry of entries) {
        if (entry.isDirectory() && CLAUDE_SESSION_UUID.test(entry.name)) {
          sessionDirs.add(join(dirPath, entry.name))
        }
      }
    },
    excludeFile: async (file, signal) => {
      const id = basename(file.path, extname(file.path))
      if (!CLAUDE_SESSION_UUID.test(id)) {
        return false
      }
      const excluded =
        sessionDirs.has(join(dirname(file.path), id)) &&
        (await isClaudeSessionArchived(file, signal))
      ;(excluded ? archived : live).add(id)
      return excluded
    },
    archivedSessionIds: () => withoutLiveCopies(archived, live)
  }
}

/** Journal sessions archived in their own cwd's buckets; a live or unreadable copy there keeps one visible. */
export async function archivedClaudeJournalSessions(
  rows: readonly { nativeId: string | null; cwd: string | null }[],
  projectRootDirs: readonly string[],
  signal?: AbortSignal
): Promise<Set<string>> {
  const idsByBucket = new Map<string, Set<string>>()
  for (const { nativeId, cwd } of rows) {
    if (!nativeId || !cwd || !CLAUDE_SESSION_UUID.test(nativeId)) {
      continue
    }
    for (const name of claudeProjectBuckets(cwd)) {
      for (const rootDir of projectRootDirs) {
        const bucket = join(rootDir, name)
        const ids = idsByBucket.get(bucket) ?? new Set()
        idsByBucket.set(bucket, ids.add(nativeId))
      }
    }
  }
  const archived = new Set<string>()
  const live = new Set<string>()
  await mapWithConcurrency([...idsByBucket], ARCHIVE_LOOKUP_CONCURRENCY, async ([bucket, ids]) => {
    let entries: Dirent[]
    try {
      entries = await wslGatedReaddir(bucket, 'scan', signal)
    } catch (error) {
      // A cwd too long to be a folder name has no such bucket.
      if (!isMissingTranscriptPathError(error) && errnoCodeOrUnknown(error) !== 'ENAMETOOLONG') {
        ids.forEach((id) => live.add(id))
      }
      return
    }
    const folders = new Set(entries.flatMap((entry) => (entry.isDirectory() ? [entry.name] : [])))
    for (const entry of entries) {
      const id = basename(entry.name, '.jsonl')
      if (id === entry.name || !entry.isFile() || !ids.has(id)) {
        continue
      }
      const excluded = folders.has(id) && (await isArchivedAt(join(bucket, entry.name), signal))
      ;(excluded ? archived : live).add(id)
    }
  })
  return withoutLiveCopies(archived, live)
}

function withoutLiveCopies(archived: ReadonlySet<string>, live: ReadonlySet<string>): Set<string> {
  return new Set([...archived].filter((id) => !live.has(id)))
}

async function isArchivedAt(path: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const stats = await wslGatedLstat(path, 'scan', signal)
    return await isClaudeSessionArchived(
      { path, mtimeMs: stats.mtimeMs, sizeBytes: stats.size },
      signal
    )
  } catch {
    return false
  }
}

async function isClaudeSessionArchived(
  file: ClaudeTranscriptFile,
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
      file.mtimeMs <= archivedAt ||
      (Number.isFinite(archivedAt) && !(await hasLaterClaudePrompt(file, archivedAt, signal)))
    )
  } catch {
    // Discovery handles cancellation when it consumes the file or batch.
    return false
  }
}

async function hasLaterClaudePrompt(
  { path, sizeBytes = 0 }: ClaudeTranscriptFile,
  archivedAt: number,
  signal?: AbortSignal
): Promise<boolean> {
  // Records are appended in time order, so widen from the end until the window predates the archive.
  for (let bytes = PROMPT_TAIL_BYTES; ; bytes *= 4) {
    const start = Math.max(0, sizeBytes - bytes)
    const input = openTranscriptReadStream(path, { start }, 'scan', signal)
    let cutRecord = start > 0
    let oldestAt = Number.NaN
    try {
      // An oversized record leaves the session visible because it could contain a newer prompt.
      for await (const { line } of splitTranscriptStreamLines(
        input,
        MAX_SESSION_TRANSCRIPT_RECORD_BYTES
      )) {
        if (cutRecord) {
          cutRecord = false
          continue
        }
        const mayBePrompt = line.includes('"user"') || line.includes('"queued_command"')
        const row = mayBePrompt || Number.isNaN(oldestAt) ? parseJsonObject(line) : null
        const recordedAt =
          typeof row?.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
        if (row && mayBePrompt && recordedAt > archivedAt && isClaudePromptRecord(row)) {
          return true
        }
        oldestAt = Number.isNaN(oldestAt) ? recordedAt : oldestAt
      }
    } finally {
      input.destroy()
    }
    if (start === 0 || oldestAt <= archivedAt) {
      return false
    }
  }
}

function isClaudePromptRecord(row: Record<string, unknown>): boolean {
  if (row.isSidechain === true) {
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
  // Claude names the sender here on rows that start a turn, so leading markup is no control record.
  const isStampedPrompt = row.turnOrigin === 'sdk' || row.turnOrigin === 'human'
  return (
    row.type === 'user' &&
    row.isMeta !== true &&
    row.isCompactSummary !== true &&
    row.isVirtual !== true &&
    row.isVisibleInTranscriptOnly !== true &&
    row.textNotTyped !== true &&
    row.handedOff !== true &&
    (row.toolUseResult ?? null) === null &&
    row.wakeupSource === undefined &&
    row.scheduledTaskId === undefined &&
    PROMPT_TURN_ORIGINS.has(row.turnOrigin) &&
    isClaudePrompt(
      asRecord(row.message)?.content,
      row.origin ?? (isStampedPrompt ? { kind: 'human' } : undefined)
    )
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
