import SyncDatabase from '../../sqlite/sync-database'
import { runBunSyncGc } from '../../sqlite/sync-database-runtime'
import type { TranscriptMessage as SourceMessage } from '../../ai-vault/transcripts/session-transcript-consumers'
import { ownRetainedString } from '../../../shared/text/own-retained-string'

type TranscriptMessage = SourceMessage & { cjkEdges?: number }

const STAGING_BUDGET_BYTES = 2 * 1024 * 1024
const IMPORT_WINDOW_MS = 500

/** Shared by all handles; a capped row can overshoot the resident budget by at most 16,256 bytes. */
export class SessionSearchStagingBudget {
  readonly buffers = new Set<SessionSearchWriteBuffer>()
  bytes = 0

  private committedBytes?: number
  private burst?: { bytes: number; startedAt: number }

  constructor(trackImport = false) {
    if (trackImport) {
      this.committedBytes = 0
    }
  }

  get analysisDue(): boolean {
    return this.committedBytes !== undefined && this.committedBytes >= STAGING_BUDGET_BYTES
  }

  finishAnalysis(refreshed: boolean): void {
    this.committedBytes = undefined
    if (refreshed && 'bun' in process.versions) {
      this.burst = { bytes: 0, startedAt: 0 }
    }
  }

  resetBurst(): void {
    if (this.burst) {
      this.burst.bytes = 0
    }
  }

  // Require a full budget in one window. Slower writes give Bun's idle GC time to run.
  noteCommitted(bytes: number): void {
    if (this.committedBytes !== undefined) {
      this.committedBytes += bytes
      return
    }
    const burst = this.burst
    if (!burst) {
      return
    }
    const now = performance.now()
    if (burst.bytes === 0 || now - burst.startedAt >= IMPORT_WINDOW_MS) {
      burst.startedAt = now
      burst.bytes = bytes
      return
    }
    burst.bytes += bytes
    if (burst.bytes >= STAGING_BUDGET_BYTES) {
      burst.bytes = 0
      try {
        runBunSyncGc()
      } catch {
        // Optional cleanup must not invalidate a successful commit.
        this.burst = undefined
      }
    }
  }

  retain(bytes: number): void {
    this.bytes += bytes
    if (this.bytes > STAGING_BUDGET_BYTES) {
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
        CREATE TABLE messages(role TEXT NOT NULL, text TEXT NOT NULL, ts TEXT, text_truncated INTEGER NOT NULL, cjk_edges INTEGER NOT NULL)`)
    }
    const db = this.spilled
    db.exec('BEGIN')
    try {
      const insert = db.prepare(
        'INSERT INTO messages(role, text, ts, text_truncated, cjk_edges) VALUES (?, ?, ?, ?, ?)'
      )
      for (let i = this.pendingStart; i < this.pending.length; i++) {
        const row = this.pending[i]!
        insert.run(row.role, row.text, row.timestamp, row.textTruncated ? 1 : 0, row.cjkEdges ?? 0)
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

  /** Drain at most maxChars of buffered or spilled rows so large anonymous commits stay bounded per tick. */
  takeChunk(maxChars: number): TranscriptMessage[] {
    this.draining = true
    const chunk: TranscriptMessage[] = []
    let chars = 0
    while (this.spilled && (chunk.length === 0 || chars < maxChars)) {
      const rows = this.spilled
        .prepare(
          'SELECT rowid, role, text, ts, text_truncated, cjk_edges FROM messages WHERE rowid > ? ORDER BY rowid LIMIT 256'
        )
        .all(this.spilledAfterRowId)
      if (rows.length === 0) {
        this.spilled.close()
        this.budget.resetBurst()
        this.spilled = null
        this.spilledAfterRowId = 0
        break
      }
      for (const row of rows) {
        if (
          typeof row.rowid !== 'number' ||
          (row.role !== 'user' && row.role !== 'assistant' && row.role !== 'tool') ||
          typeof row.text !== 'string' ||
          typeof row.cjk_edges !== 'number' ||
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
          ...(row.cjk_edges ? { cjkEdges: row.cjk_edges } : {}),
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
        .prepare('SELECT role, text, ts, text_truncated, cjk_edges FROM messages ORDER BY rowid')
        .iterate()) {
        if (
          (row.role !== 'user' && row.role !== 'assistant' && row.role !== 'tool') ||
          typeof row.text !== 'string' ||
          typeof row.cjk_edges !== 'number' ||
          (row.ts !== null && typeof row.ts !== 'string') ||
          (row.text_truncated !== 0 && row.text_truncated !== 1)
        ) {
          throw new Error('Invalid staged transcript message')
        }
        yield {
          role: row.role,
          text: row.text,
          timestamp: row.ts,
          ...(row.cjk_edges ? { cjkEdges: row.cjk_edges } : {}),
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

  clear(indexed = false): void {
    const releasedBytes = this.residentBytes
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
    if (spilled) {
      spilled.close()
      this.budget.resetBurst()
    } else if (indexed && releasedBytes > 0) {
      this.budget.noteCommitted(releasedBytes)
    }
  }
}
