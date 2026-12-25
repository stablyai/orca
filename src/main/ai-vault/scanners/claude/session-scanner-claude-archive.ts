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

const CLAUDE_SESSION_UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const ARCHIVE_MARKER_BYTES = 4096
const ARCHIVE_LOOKUP_CONCURRENCY = 4
const PROMPT_TAIL_BYTES = 64 * 1024
// Prompts sent through the Claude SDK, as Orca's own chats do, also unarchive a session.
const PROMPT_TURN_ORIGINS = new Set<unknown>([undefined, 'human', 'sdk', 'unknown'])
const LEGACY_NON_PROMPT = /^(?:<[a-z][\w-]*[\s>]|\[Request interrupted by user[^\]]*\])/

type ClaudeTranscriptFile = Pick<FileWithMtime, 'path' | 'mtimeMs' | 'sizeBytes'>

export type ClaudeArchiveFilter = {
  archivedSessionIds: Set<string>
  onDirectoryEntries: (dirPath: string, entries: readonly Dirent[]) => void
  excludeFile: (file: ClaudeTranscriptFile, signal?: AbortSignal) => Promise<boolean>
}

/** Hides archived transcripts from a walk; only sessions with a folder can hold a marker. */
export function claudeArchiveFilter(): ClaudeArchiveFilter {
  const archivedSessionIds = new Set<string>()
  const sessionDirs = new Set<string>()
  return {
    archivedSessionIds,
    onDirectoryEntries: (dirPath, entries) => {
      for (const entry of entries) {
        if (entry.isDirectory() && CLAUDE_SESSION_UUID.test(entry.name)) {
          sessionDirs.add(join(dirPath, entry.name))
        }
      }
    },
    excludeFile: async (file, signal) => {
      const id = basename(file.path, extname(file.path))
      if (
        !sessionDirs.has(join(dirname(file.path), id)) ||
        !(await isClaudeSessionArchived(file, signal))
      ) {
        return false
      }
      archivedSessionIds.add(id)
      return true
    }
  }
}

/** Journal sessions whose every Claude transcript is archived; a live or unreadable copy keeps one visible. */
export async function archivedClaudeJournalSessions(
  rows: readonly { nativeId: string | null; cwd: string | null }[],
  projectRootDirs: readonly string[],
  signal?: AbortSignal
): Promise<Set<string>> {
  const archived = new Set<string>()
  const pending = new Set<string>()
  const checkCopy = async (bucket: string, id: string): Promise<void> => {
    const path = join(bucket, `${id}.jsonl`)
    try {
      const stats = await wslGatedLstat(path, 'scan', signal)
      if (!stats.isFile()) {
        return
      }
      const file = { path, mtimeMs: stats.mtimeMs, sizeBytes: stats.size }
      if (await isClaudeSessionArchived(file, signal)) {
        archived.add(id)
      } else {
        pending.delete(id)
      }
    } catch (error) {
      if (!isMissingTranscriptPathError(error) && errnoCodeOrUnknown(error) !== 'ENAMETOOLONG') {
        pending.delete(id)
      }
    }
  }
  await mapWithConcurrency(rows, ARCHIVE_LOOKUP_CONCURRENCY, async ({ nativeId, cwd }) => {
    if (!nativeId || !CLAUDE_SESSION_UUID.test(nativeId)) {
      return
    }
    pending.add(nativeId)
    for (const bucket of cwd ? claudeProjectBuckets(cwd) : []) {
      for (const rootDir of projectRootDirs) {
        if (pending.has(nativeId)) {
          await checkCopy(join(rootDir, bucket), nativeId)
        }
      }
    }
  })
  // A moved transcript sits outside its recorded cwd's bucket, so list the roots once for all such rows.
  try {
    for (const rootDir of pending.size > 0 ? projectRootDirs : []) {
      const buckets = (await listExisting(rootDir, signal)).filter((entry) => entry.isDirectory())
      await mapWithConcurrency(buckets, ARCHIVE_LOOKUP_CONCURRENCY, async ({ name }) => {
        const bucket = join(rootDir, name)
        for (const entry of await listExisting(bucket, signal)) {
          const id = basename(entry.name, '.jsonl')
          if (id !== entry.name && pending.has(id)) {
            await checkCopy(bucket, id)
          }
        }
      })
    }
  } catch {
    return new Set()
  }
  return new Set([...archived].filter((id) => pending.has(id)))
}

async function listExisting(dirPath: string, signal?: AbortSignal): Promise<Dirent[]> {
  try {
    return await wslGatedReaddir(dirPath, 'scan', signal)
  } catch (error) {
    if (isMissingTranscriptPathError(error)) {
      return []
    }
    throw error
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
