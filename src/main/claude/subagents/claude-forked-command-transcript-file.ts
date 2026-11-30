// A forked command's own transcript, read incrementally through one pinned descriptor.

import { constants, type Stats } from 'node:fs'
import { lstat, open, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { findClaudeSessionFile } from '../../native-chat/transcript-discovery/session-file-resolver-claude-probe'
import { LOCAL_READ_OPEN_FLAGS } from '../../filesystem/local-file-io/local-regular-file-read'

/** A longer line is skipped whole; it still counts against this bound while it is read. */
export const CLAUDE_FORKED_TRANSCRIPT_LINE_MAX_BYTES = 1024 * 1024
/** Past this the file is no longer read. */
const FILE_MAX_BYTES = 64 * 1024 * 1024
const READ_CHUNK_BYTES = 64 * 1024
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
  const parent = await findClaudeSessionFile(location.projectsDir, location.sessionId, {
    cwd: location.cwd,
    cwdBucketsOnly: true,
    ...(signal ? { signal } : {})
  })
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
  private offset = 0
  private scratch: Buffer[] = []
  private scratchBytes = 0
  private skipping = false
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
    return this.scratchBytes > 0 || this.skipping
  }

  /** Complete lines appended since the last read, within `budget` bytes and `maxLines` lines.
   *  Null once the path names another file, the file shrank, or it outgrew its bound. */
  async read(budget: number, maxLines: number): Promise<ClaudeForkedTranscriptRead | null> {
    if (this.reading || this.closed) {
      throw new Error('forked command transcript read already in flight or closed')
    }
    this.reading = true
    try {
      const before = await this.handle.stat()
      if (!before.isFile() || !sameFile(before, this.pinned) || before.size < this.offset) {
        return null
      }
      const start = this.offset + this.scratchBytes
      const end = Math.min(before.size, start + budget)
      if (end > FILE_MAX_BYTES) {
        return null
      }
      const chunks: Buffer[] = []
      for (let at = start; at < end; ) {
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
      const data = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks)
      const lines = this.split(data, maxLines)
      return {
        lines,
        more: this.offset + this.scratchBytes < before.size,
        grew: data.byteLength > 0
      }
    } finally {
      this.reading = false
    }
  }

  close(): void {
    if (!this.closed) {
      this.closed = true
      this.scratch = []
      this.scratchBytes = 0
      void this.handle.close().catch(() => {})
    }
  }

  // Splitting at newline bytes keeps every multibyte character inside its own line.
  private split(data: Buffer, maxLines: number): string[] {
    const lines: string[] = []
    let from = 0
    while (from < data.byteLength) {
      const newline = data.indexOf(0x0a, from)
      if (newline === -1) {
        this.hold(data.subarray(from))
        return lines
      }
      const part = data.subarray(from, newline)
      if (this.skipping) {
        this.skipping = false
      } else if (this.scratchBytes + part.byteLength <= CLAUDE_FORKED_TRANSCRIPT_LINE_MAX_BYTES) {
        const line = (this.scratchBytes ? Buffer.concat([...this.scratch, part]) : part).toString(
          'utf8'
        )
        lines.push(line.endsWith('\r') ? line.slice(0, -1) : line)
      }
      this.offset += this.scratchBytes + part.byteLength + 1
      this.scratch = []
      this.scratchBytes = 0
      from = newline + 1
      if (lines.length >= maxLines) {
        // The rest is read again next time, from the consumed offset.
        return lines
      }
    }
    return lines
  }

  private hold(rest: Buffer): void {
    if (this.skipping) {
      this.offset += rest.byteLength
      return
    }
    if (this.scratchBytes + rest.byteLength > CLAUDE_FORKED_TRANSCRIPT_LINE_MAX_BYTES) {
      this.offset += this.scratchBytes + rest.byteLength
      this.scratch = []
      this.scratchBytes = 0
      this.skipping = true
      return
    }
    // Copy so the read buffer is not retained.
    this.scratch.push(Buffer.from(rest))
    this.scratchBytes += rest.byteLength
  }
}
