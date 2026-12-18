import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import SyncDatabase from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { TranscriptMessage } from '../../ai-vault/transcripts/session-transcript-consumers'
import { ownRetainedString } from '../../../shared/text/own-retained-string'

// Bound the synchronous owner change in the first commit.
const MAX_RETAINED_ROWS = 32_768

/** Shared by all handles; a capped row can overshoot the resident budget by at most 16,256 bytes. */
export class SessionSearchStagingBudget {
  readonly buffers = new Set<SessionSearchWriteBuffer>()
  bytes = 0
  retain(bytes: number): void {
    this.bytes += bytes
    if (this.bytes > 2 * 1024 * 1024) {
      for (const buffer of this.buffers) {
        buffer.spill()
      }
    }
  }
}

/** Anonymous reads stay private until commit; large reads spill to a disposable SQLite file. */
export class SessionSearchWriteBuffer {
  private readonly pending: TranscriptMessage[] = []
  private pendingStart = 0
  private characters = 0
  private spilledCharacters = 0
  private spilledAfterRowId = 0
  private residentBytes = 0
  private draining = false
  private spilled: SyncDatabase | null = null

  constructor(
    private readonly commitChars: number,
    private readonly budget = new SessionSearchStagingBudget()
  ) {
    budget.buffers.add(this)
  }

  get ready(): boolean {
    return this.characters >= this.commitChars
  }

  get spillReady(): boolean {
    return this.characters - this.spilledCharacters >= this.commitChars
  }

  get hasSpilled(): boolean {
    return this.spilled !== null
  }

  get totalCharacters(): number {
    return this.characters
  }

  get isEmpty(): boolean {
    return this.spilled === null && this.pendingStart >= this.pending.length
  }

  add(message: TranscriptMessage): void {
    message.text = ownRetainedString(message.text)
    this.pending.push(message)
    this.characters += message.text.length
    const bytes = message.text.length * 2 + 256
    this.residentBytes += bytes
    this.budget.retain(bytes)
  }

  spill(): void {
    if (this.draining || this.pendingStart >= this.pending.length) {
      return
    }
    if (!this.spilled) {
      // An empty filename is a private temporary database deleted when its connection closes.
      this.spilled = new SyncDatabase('')
      // Why: per-handle native page caches must not grow with staged transcript size.
      this.spilled.exec(`PRAGMA temp_store = FILE; PRAGMA cache_size = -64;
        PRAGMA mmap_size = 0;
        CREATE TABLE messages(role TEXT NOT NULL, text TEXT NOT NULL, ts TEXT, text_truncated INTEGER NOT NULL)`)
    }
    const db = this.spilled
    db.exec('BEGIN')
    try {
      const insert = db.prepare(
        'INSERT INTO messages(role, text, ts, text_truncated) VALUES (?, ?, ?, ?)'
      )
      for (let i = this.pendingStart; i < this.pending.length; i++) {
        const row = this.pending[i]!
        insert.run(row.role, row.text, row.timestamp, row.textTruncated ? 1 : 0)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    this.pending.length = 0
    this.pendingStart = 0
    this.spilledCharacters = this.characters
    this.budget.bytes -= this.residentBytes
    this.residentBytes = 0
  }

  // A Kimi wire can grow without its manifest changing. Keep the indexed prefix if every search row still matches.
  async skipIndexedPrefix(
    db: SyncDatabase,
    owner: number,
    aborted: () => boolean
  ): Promise<boolean> {
    this.spill()
    if (!this.spilled) {
      return false
    }
    const prior = db.prepare(`SELECT m.id, m.role, m.ts, m.text_truncated,
        CASE m.role WHEN 'user' THEN f.user_text WHEN 'assistant' THEN f.assistant_text END AS text
        FROM messages m LEFT JOIN messages_fts f ON f.rowid = m.id
        WHERE m.session_row_id = ? AND m.id > ? ORDER BY m.id LIMIT 128`)
    const staged = this.spilled.prepare(
      'SELECT role, ts, text_truncated, text FROM messages WHERE rowid > ? ORDER BY rowid LIMIT 128'
    )
    const same = (old: SqliteRow | undefined, next: SqliteRow | undefined) =>
      old &&
      next &&
      old.role === next.role &&
      old.ts === next.ts &&
      old.text_truncated === next.text_truncated &&
      old.text === next.text

    // Catch edits to the last message before comparing the entire transcript.
    const tail = db
      .prepare(`SELECT max(id) AS id, count(*) AS n FROM (
        SELECT id FROM messages WHERE session_row_id = ? ORDER BY id LIMIT ?
      )`)
      .get(owner, MAX_RETAINED_ROWS + 1)
    if (
      !tail?.id ||
      Number(tail.n) > MAX_RETAINED_ROWS ||
      !same(prior.get(owner, Number(tail.id) - 1), staged.get(Number(tail.n) - 1))
    ) {
      return false
    }
    let last = 0
    let consumed = 0
    while (!aborted()) {
      const rows = prior.all(owner, last)
      if (rows.length === 0) {
        this.spilledAfterRowId = consumed
        return consumed > 0
      }
      const candidates = staged.all(consumed)
      for (const [index, row] of rows.entries()) {
        if (!same(row, candidates[index])) {
          return false
        }
        last = Number(row.id)
      }
      consumed += rows.length
      await yieldToEventLoop()
    }
    return false
  }

  /** Drain at most maxChars of buffered or spilled rows so large anonymous commits stay bounded per tick. */
  takeChunk(maxChars: number): TranscriptMessage[] {
    this.draining = true
    const chunk: TranscriptMessage[] = []
    let chars = 0
    while (this.spilled && (chunk.length === 0 || chars < maxChars)) {
      const rows = this.spilled
        .prepare(
          'SELECT rowid, role, text, ts, text_truncated FROM messages WHERE rowid > ? ORDER BY rowid LIMIT 256'
        )
        .all(this.spilledAfterRowId)
      if (rows.length === 0) {
        this.spilled.close()
        this.spilled = null
        this.spilledAfterRowId = 0
        break
      }
      for (const row of rows) {
        if (
          typeof row.rowid !== 'number' ||
          (row.role !== 'user' && row.role !== 'assistant' && row.role !== 'tool') ||
          typeof row.text !== 'string' ||
          (row.ts !== null && typeof row.ts !== 'string') ||
          (row.text_truncated !== 0 && row.text_truncated !== 1)
        ) {
          throw new Error('Invalid staged transcript message')
        }
        this.spilledAfterRowId = row.rowid
        chunk.push({
          role: row.role,
          text: row.text,
          timestamp: row.ts,
          ...(row.text_truncated === 1 ? { textTruncated: true as const } : {})
        })
        chars += row.text.length
        if (chars >= maxChars) {
          return chunk
        }
      }
    }
    while (this.pendingStart < this.pending.length && (chunk.length === 0 || chars < maxChars)) {
      const row = this.pending[this.pendingStart++]!
      const bytes = row.text.length * 2 + 256
      this.residentBytes = Math.max(0, this.residentBytes - bytes)
      this.budget.bytes = Math.max(0, this.budget.bytes - bytes)
      chunk.push(row)
      chars += row.text.length
    }
    if (this.pendingStart >= this.pending.length) {
      this.pending.length = 0
      this.pendingStart = 0
      this.budget.bytes = Math.max(0, this.budget.bytes - this.residentBytes)
      this.residentBytes = 0
    }
    return chunk
  }

  *rows(): Generator<TranscriptMessage> {
    if (this.spilled) {
      for (const row of this.spilled
        .prepare('SELECT role, text, ts, text_truncated FROM messages ORDER BY rowid')
        .iterate()) {
        if (
          (row.role !== 'user' && row.role !== 'assistant' && row.role !== 'tool') ||
          typeof row.text !== 'string' ||
          (row.ts !== null && typeof row.ts !== 'string') ||
          (row.text_truncated !== 0 && row.text_truncated !== 1)
        ) {
          throw new Error('Invalid staged transcript message')
        }
        yield {
          role: row.role,
          text: row.text,
          timestamp: row.ts,
          ...(row.text_truncated === 1 ? { textTruncated: true as const } : {})
        }
      }
    }
    yield* this.pending
  }

  release(): void {
    this.clear()
    this.budget.buffers.delete(this)
  }

  clear(): void {
    this.budget.bytes -= this.residentBytes
    this.residentBytes = 0
    this.pending.length = 0
    this.pendingStart = 0
    this.characters = 0
    this.spilledCharacters = 0
    this.spilledAfterRowId = 0
    this.draining = false
    const spilled = this.spilled
    this.spilled = null
    spilled?.close()
  }
}
