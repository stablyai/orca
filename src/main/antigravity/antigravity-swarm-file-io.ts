// Async bounded, racy-stat-safe file reads, bounded transcript tail reads, undelivered stop
// notices, and process-free optional git HEAD branch resolution for Antigravity Swarm storage.

import type { Stats } from 'node:fs'
import { open, readdir, stat, type FileHandle } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import {
  stopNoticeFromMessage,
  type UndeliveredStopNotice
} from '../../shared/antigravity-swarm/antigravity-swarm-transcript-summary'
import {
  classifyReadAgainstCache,
  isStatCleanUnchanged,
  type CachedFileStat
} from './antigravity-racy-stat'
import {
  NONBLOCK_READ_FLAGS,
  openContainedFileInBrain,
  readBoundedFromHandle,
  readContainedBoundedFile
} from './antigravity-swarm-contained-io'
import { isPathWithinRealBrain } from './antigravity-swarm-paths'

const MAX_TRANSCRIPT_TAIL_BYTES = 2 * 1024 * 1024
const TRANSCRIPT_INITIAL_TAIL_BYTES = 256 * 1024
const MAX_UNDELIVERED_BYTES = 512 * 1024
const MAX_GIT_HEAD_BYTES = 4096

export type BoundedTextRead =
  | { kind: 'missing' | 'too_large' | 'error' }
  | { kind: 'ok'; text: string; mtimeMs: number; size: number; ino: number; stat: CachedFileStat }

type CachedTextEntry = {
  stat: CachedFileStat
  ino: number
  dev: number
  text: string
}

export async function readExact(
  handle: FileHandle,
  length: number,
  position: number
): Promise<Buffer | null> {
  if (length <= 0) {
    return Buffer.alloc(0)
  }
  const buf = Buffer.allocUnsafe(length)
  let total = 0
  while (total < length) {
    const { bytesRead } = await handle.read(buf, total, length - total, position + total)
    if (bytesRead <= 0) {
      return null
    }
    total += bytesRead
  }
  return buf
}

export function splitNonEmptyLines(buf: Buffer): string[] {
  const out: string[] = []
  let pos = 0
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos)
    const end = nl === -1 ? buf.length : nl
    if (end > pos) {
      const line = buf.toString('utf8', pos, end)
      if (line.trim().length > 0) {
        out.push(line)
      }
    }
    pos = end + 1
  }
  return out
}

export async function readBoundedFile(
  filePath: string,
  maxBytes: number
): Promise<
  | { kind: 'missing' | 'too_large' | 'error' }
  | { kind: 'ok'; buffer: Buffer; mtimeMs: number; size: number; ino: number }
> {
  let handle: FileHandle | null = null
  try {
    handle = await open(filePath, NONBLOCK_READ_FLAGS)
    const st = await handle.stat()
    return await readBoundedFromHandle(handle, st, maxBytes)
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : ''
    return { kind: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'error' }
  } finally {
    if (handle) {
      await handle.close().catch(() => {})
    }
  }
}

export class RacyStatTextCache {
  private readonly entries = new Map<string, CachedTextEntry>()
  private readonly maxEntries: number

  constructor(maxEntries = 512) {
    this.maxEntries = maxEntries
  }

  async read(brainDir: string, filePath: string, maxBytes: number): Promise<BoundedTextRead> {
    const statStartedAt = Date.now()
    const opened = await openContainedFileInBrain(brainDir, filePath)
    if (!opened.ok) {
      if (opened.error !== 'error') {
        this.entries.delete(filePath)
      }
      return { kind: opened.error === 'error' ? 'error' : 'missing' }
    }
    try {
      const st = opened.stat
      if (st.size > maxBytes) {
        this.entries.delete(filePath)
        return { kind: 'too_large' }
      }
      const hit = this.entries.get(filePath)
      if (hit && hit.ino === st.ino && hit.dev === st.dev && isStatCleanUnchanged(st, hit.stat)) {
        this.entries.delete(filePath)
        this.entries.set(filePath, hit)
        return {
          kind: 'ok',
          text: hit.text,
          mtimeMs: st.mtimeMs,
          size: st.size,
          ino: st.ino,
          stat: hit.stat
        }
      }
      const read = await readBoundedFromHandle(opened.handle, st, maxBytes)
      if (read.kind !== 'ok') {
        if (read.kind === 'missing' || read.kind === 'too_large') {
          this.entries.delete(filePath)
        }
        return read
      }
      const text = read.buffer.toString('utf8')
      const check = classifyReadAgainstCache(
        { mtimeMs: read.mtimeMs, size: read.size },
        hit && hit.ino === read.ino && hit.dev === read.dev ? hit.stat : undefined,
        text,
        statStartedAt
      )
      const nextStat = check.stat ?? hit?.stat ?? { mtimeMs: read.mtimeMs, size: read.size }
      this.entries.delete(filePath)
      this.entries.set(filePath, { stat: nextStat, ino: read.ino, dev: read.dev, text })
      if (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next().value
        if (oldest !== undefined) {
          this.entries.delete(oldest)
        }
      }
      return {
        kind: 'ok',
        text,
        mtimeMs: read.mtimeMs,
        size: read.size,
        ino: read.ino,
        stat: nextStat
      }
    } finally {
      await opened.handle.close().catch(() => {})
    }
  }
}

export async function readBoundedTranscriptLinesFromHandle(
  handle: FileHandle,
  st: Stats
): Promise<{ lines: string[]; mtimeMs: number; size: number; ino: number; dev: number } | null> {
  if (!st.isFile()) {
    return null
  }
  if (st.size <= TRANSCRIPT_INITIAL_TAIL_BYTES) {
    const buf = await readExact(handle, st.size, 0)
    return buf
      ? {
          lines: splitNonEmptyLines(buf),
          mtimeMs: st.mtimeMs,
          size: st.size,
          ino: st.ino,
          dev: st.dev
        }
      : null
  }
  const windowSize = Math.min(st.size, MAX_TRANSCRIPT_TAIL_BYTES)
  const startPos = st.size - windowSize
  const buf = await readExact(handle, windowSize, startPos)
  if (!buf) {
    return null
  }
  let slice = buf
  if (startPos > 0) {
    const firstNl = buf.indexOf(0x0a)
    if (firstNl !== -1) {
      slice = buf.subarray(firstNl + 1)
    }
  }
  return {
    lines: splitNonEmptyLines(slice),
    mtimeMs: st.mtimeMs,
    size: st.size,
    ino: st.ino,
    dev: st.dev
  }
}

/** Reads a bounded tail of a transcript.jsonl file (<= 2 MiB window for large transcripts). */
export async function readBoundedTranscriptLines(
  brainDir: string,
  filePath: string
): Promise<{ lines: string[]; mtimeMs: number; size: number; ino: number } | null> {
  const opened = await openContainedFileInBrain(brainDir, filePath)
  if (!opened.ok) {
    return null
  }
  try {
    return await readBoundedTranscriptLinesFromHandle(opened.handle, opened.stat)
  } catch {
    return null
  } finally {
    await opened.handle.close().catch(() => {})
  }
}

/** Reads undelivered stop notices from `<messagesDir>/undelivered/<id>` -> `<messagesDir>/<id>.json`. */
export async function readUndeliveredStopNotices(
  brainDir: string,
  messagesDir: string
): Promise<UndeliveredStopNotice[]> {
  const undeliveredDir = join(messagesDir, 'undelivered')
  if (!(await isPathWithinRealBrain(brainDir, undeliveredDir))) {
    return []
  }
  let ids: string[]
  try {
    ids = await readdir(undeliveredDir)
  } catch {
    return []
  }
  const notices: UndeliveredStopNotice[] = []
  for (const id of ids) {
    if (!id || id.startsWith('.') || id.includes('/') || id.includes('\\')) {
      continue
    }
    const msgPath = join(messagesDir, `${id}.json`)
    const read = await readContainedBoundedFile(brainDir, msgPath, MAX_UNDELIVERED_BYTES)
    if (read.kind !== 'ok') {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(read.buffer.toString('utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const sender = 'sender' in parsed && typeof parsed.sender === 'string' ? parsed.sender : ''
        const content =
          'content' in parsed && typeof parsed.content === 'string' ? parsed.content : ''
        const notice = stopNoticeFromMessage(sender, content)
        if (notice.all || notice.taskId) {
          notices.push(notice)
        }
      }
    } catch {
      // ignore malformed message file
    }
  }
  return notices
}

/** Reads current branch name from `<workspace>/.git/HEAD` without spawning git (Folder Workspace safe). */
export async function readOptionalGitBranch(workspacePath: string): Promise<string | undefined> {
  if (!workspacePath || !isAbsolute(workspacePath)) {
    return undefined
  }
  const dotGit = join(workspacePath, '.git')
  let st
  try {
    st = await stat(dotGit)
  } catch {
    return undefined
  }
  let headPath: string | null = st.isDirectory() ? join(dotGit, 'HEAD') : null
  if (!headPath && st.isFile()) {
    const read = await readBoundedFile(dotGit, MAX_GIT_HEAD_BYTES)
    const rawGitDir =
      read.kind === 'ok'
        ? /^gitdir:\s*(.+?)\s*$/m.exec(read.buffer.toString('utf8'))?.[1]?.trim()
        : undefined
    if (rawGitDir) {
      headPath = join(
        isAbsolute(rawGitDir) ? rawGitDir : resolve(dirname(dotGit), rawGitDir),
        'HEAD'
      )
    }
  }
  const headRead = headPath ? await readBoundedFile(headPath, MAX_GIT_HEAD_BYTES) : null
  if (!headRead || headRead.kind !== 'ok') {
    return undefined
  }
  const headText = headRead.buffer.toString('utf8').trim()
  if (headText.startsWith('ref: refs/heads/')) {
    return headText.slice('ref: refs/heads/'.length).trim() || undefined
  }
  return /^[0-9a-f]{7,40}$/i.test(headText) ? headText.slice(0, 7) : undefined
}
