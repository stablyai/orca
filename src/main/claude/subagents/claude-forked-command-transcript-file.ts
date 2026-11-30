// A forked command's own transcript, read incrementally through one pinned descriptor.

import { constants, type Stats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { findClaudeSessionFile } from '../../native-chat/transcript-discovery/session-file-resolver-claude-probe'
import { LOCAL_READ_OPEN_FLAGS } from '../../filesystem/local-file-io/local-regular-file-read'

/** A longer line is skipped whole; it still counts against this bound while it is read. */
export const CLAUDE_FORKED_TRANSCRIPT_LINE_MAX_BYTES = 1024 * 1024
/** Past this the file is no longer read. */
const FILE_MAX_BYTES = 64 * 1024 * 1024
const READ_CHUNK_BYTES = 64 * 1024
/** The bytes before each read are read again and must match, so a rewritten file is refused. */
const ANCHOR_BYTES = 64
const OPEN_FLAGS = LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0)
// Session and task ids become path segments.
const NATIVE_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/

export type ClaudeForkedTranscriptLocation = {
  projectsDir: string
  cwd: string
  sessionId: string
  taskId: string
}

/** The child file's path beside the parent transcript in the cwd's own bucket, or null. */
export async function locateClaudeForkedCommandTranscript(
  location: ClaudeForkedTranscriptLocation,
  signal?: AbortSignal
): Promise<string | null> {
  if (!NATIVE_SEGMENT.test(location.sessionId) || !NATIVE_SEGMENT.test(location.taskId)) {
    return null
  }
  // Claude names the bucket after the folder as given, or as resolved through a link.
  const resolved = await realpath(location.cwd).catch(() => location.cwd)
  let parent: string | null = null
  for (const cwd of new Set([location.cwd, resolved])) {
    parent ??= await findClaudeSessionFile(location.projectsDir, location.sessionId, {
      cwd,
      cwdBucketsOnly: true,
      ...(signal ? { signal } : {})
    })
  }
  return parent
    ? join(dirname(parent), location.sessionId, 'subagents', `agent-${location.taskId}.jsonl`)
    : null
}

async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch {
    return null
  }
}

function sameFile(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

export type ClaudeForkedTranscriptRead = {
  lines: string[]
  /** Bytes past what this read consumed were already on disk. */
  more: boolean
  /** Bytes were consumed, including a partial or skipped line. */
  grew: boolean
}

export class ClaudeForkedTranscriptCursor {
  /** File position of `buffered[0]`. */
  private offset = 0
  /** Bytes read from disk and not yet consumed: complete lines a budget left, and a partial tail. */
  private buffered: Buffer = Buffer.alloc(0)
  private skipping = false
  /** The largest size seen; a file never shrinks under a reader that keeps its bytes. */
  private seenSize = 0
  /** The last bytes read from disk, ending where the next read starts. */
  private anchor: Buffer = Buffer.alloc(0)
  private reading = false
  private closed = false

  private constructor(
    private readonly path: string,
    private readonly handle: FileHandle,
    private readonly pinned: Stats
  ) {}

  /** Null while the file is missing, or when it or a folder above it is not a plain entry. */
  static async open(path: string): Promise<ClaudeForkedTranscriptCursor | null> {
    const subagents = dirname(path)
    for (const dir of [dirname(subagents), subagents]) {
      const info = await lstatOrNull(dir)
      if (!info?.isDirectory()) {
        return null
      }
    }
    const linked = await lstatOrNull(path)
    if (!linked?.isFile()) {
      return null
    }
    let handle: FileHandle
    try {
      handle = await open(path, OPEN_FLAGS)
    } catch {
      return null
    }
    try {
      const opened = await handle.stat()
      if (opened.isFile() && sameFile(opened, linked)) {
        return new ClaudeForkedTranscriptCursor(path, handle, opened)
      }
    } catch {
      // Closed below.
    }
    await handle.close().catch(() => {})
    return null
  }

  /** A partial line, or one being skipped, is still open at the end of what was read. */
  get pendingTail(): boolean {
    return this.buffered.byteLength > 0 || this.skipping
  }

  /** Up to `maxLines` complete lines appended since the last read, reading at most `budget` new
   *  bytes. Null once the path names another file, the file shrank, or it outgrew its bound. */
  async read(budget: number, maxLines: number): Promise<ClaudeForkedTranscriptRead | null> {
    if (this.reading || this.closed) {
      throw new Error('forked command transcript read already in flight or closed')
    }
    this.reading = true
    try {
      const before = await this.handle.stat()
      if (!before.isFile() || !sameFile(before, this.pinned) || before.size < this.seenSize) {
        return null
      }
      this.seenSize = before.size
      const lines = this.take(maxLines)
      const start = this.offset + this.buffered.byteLength
      let grew = false
      if (lines.length < maxLines && start < before.size) {
        const end = Math.min(before.size, start + budget)
        if (end > FILE_MAX_BYTES) {
          return null
        }
        const chunks: Buffer[] = []
        for (let at = start - this.anchor.byteLength; at < end; ) {
          const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, end - at))
          const { bytesRead } = await this.handle.read(chunk, 0, chunk.length, at)
          if (bytesRead === 0 || this.closed) {
            break
          }
          chunks.push(chunk.subarray(0, bytesRead))
          at += bytesRead
        }
        // Nothing read from a path that now names another file is used.
        const linked = await lstatOrNull(this.path)
        if (this.closed || !linked?.isFile() || !sameFile(linked, this.pinned)) {
          return null
        }
        const data = Buffer.concat(chunks)
        if (!data.subarray(0, this.anchor.byteLength).equals(this.anchor)) {
          return null
        }
        const fresh = data.subarray(this.anchor.byteLength)
        this.anchor = Buffer.from(data.subarray(Math.max(0, data.byteLength - ANCHOR_BYTES)))
        grew = fresh.byteLength > 0
        this.append([fresh])
        lines.push(...this.take(maxLines - lines.length))
      }
      return {
        lines,
        more:
          this.buffered.indexOf(0x0a) !== -1 ||
          this.offset + this.buffered.byteLength < before.size,
        grew
      }
    } finally {
      this.reading = false
    }
  }

  close(): void {
    if (!this.closed) {
      this.closed = true
      this.buffered = Buffer.alloc(0)
      void this.handle.close().catch(() => {})
    }
  }

  private append(chunks: Buffer[]): void {
    let data = Buffer.concat([this.buffered, ...chunks])
    if (this.skipping) {
      const newline = data.indexOf(0x0a)
      if (newline === -1) {
        this.offset += data.byteLength
        data = Buffer.alloc(0)
      } else {
        this.offset += newline + 1
        data = data.subarray(newline + 1)
        this.skipping = false
      }
    }
    this.buffered = data
  }

  // Splitting at newline bytes keeps every multibyte character inside its own line.
  private take(maxLines: number): string[] {
    const lines: string[] = []
    while (lines.length < maxLines) {
      const newline = this.buffered.indexOf(0x0a)
      if (newline === -1) {
        if (this.buffered.byteLength > CLAUDE_FORKED_TRANSCRIPT_LINE_MAX_BYTES) {
          // Skipped whole: what was read of it is dropped, and the rest up to its newline.
          this.offset += this.buffered.byteLength
          this.buffered = Buffer.alloc(0)
          this.skipping = true
        }
        break
      }
      if (newline <= CLAUDE_FORKED_TRANSCRIPT_LINE_MAX_BYTES) {
        const line = this.buffered.subarray(0, newline).toString('utf8')
        lines.push(line.endsWith('\r') ? line.slice(0, -1) : line)
      }
      this.offset += newline + 1
      this.buffered = this.buffered.subarray(newline + 1)
    }
    // Copy once lines were taken, so a small tail does not retain the whole read buffer.
    if (lines.length > 0 && this.buffered.byteLength > 0) {
      this.buffered = Buffer.from(this.buffered)
    }
    return lines
  }
}
