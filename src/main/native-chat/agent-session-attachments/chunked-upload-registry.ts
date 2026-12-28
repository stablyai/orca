import { randomUUID } from 'node:crypto'

type RegistryEntry<T> = {
  value: T
  expiresAt: number
  ttlTimer: ReturnType<typeof setTimeout> | undefined
  /** Doing I/O: it neither expires nor leaves until that I/O settles. */
  working: boolean
  /** Aborted mid-I/O: gone to callers, but it keeps its slot until the I/O settles. */
  retired: boolean
  replacement?: { resume: () => void; cancel: (reason: Error) => void }
}

export type ChunkedUploadRegistryOptions<T> = {
  maxConcurrent: number
  /** Idle expiry, restarted whenever an entry's I/O settles. */
  ttlMs: number
  tooManyMessage: string
  notFoundMessage: string
  /** Expiry only, not explicit deletion. */
  onExpire?: (value: T) => void
}

/** Bound uploads and expire idle slots so disappeared clients cannot reserve them forever. */
export class ChunkedUploadRegistry<T> {
  private readonly entries = new Map<string, RegistryEntry<T>>()

  constructor(private readonly options: ChunkedUploadRegistryOptions<T>) {}

  /** Count outstanding bytes even for a retired upload until its last write settles. */
  outstandingBytes(remaining: (upload: T) => number): number {
    let total = 0
    for (const entry of this.entries.values()) {
      total += remaining(entry.value)
    }
    return total
  }

  get size(): number {
    return this.entries.size
  }

  /** Staging starts I/O immediately. The first idle period begins when it settles. */
  createWorking(build: (uploadId: string) => T): { uploadId: string; upload: T } {
    this.pruneExpired()
    if (this.entries.size >= this.options.maxConcurrent) {
      throw new Error(this.options.tooManyMessage)
    }
    const uploadId = randomUUID()
    const upload = build(uploadId)
    this.entries.set(uploadId, {
      value: upload,
      expiresAt: Number.POSITIVE_INFINITY,
      ttlTimer: undefined,
      working: true,
      retired: false
    })
    return { uploadId, upload }
  }

  require(uploadId: string): T {
    const value = this.peek(uploadId)
    if (value === undefined) {
      throw new Error(this.options.notFoundMessage)
    }
    return value
  }

  peek(uploadId: string): T | undefined {
    this.pruneExpired()
    const entry = this.entries.get(uploadId)
    return entry && !entry.retired ? entry.value : undefined
  }

  /** Includes a retired entry with live I/O, so nothing removes what it may still write. */
  has(uploadId: string): boolean {
    return this.entries.has(uploadId)
  }

  /** A reconnect can replace an interrupted upload, even one already aborted mid-write. */
  retireMatching(matches: (upload: T) => boolean): Promise<void> | undefined {
    for (const [id, entry] of this.entries) {
      if (!matches(entry.value)) {
        continue
      }
      if (!entry.working) {
        this.expire(id)
        return undefined
      }
      // The reconnect itself may have lost its connection. Only the last caller needs a slot.
      entry.replacement?.cancel(new Error(this.options.notFoundMessage))
      entry.retired = true
      return new Promise<void>((resume, cancel) => {
        entry.replacement = { resume, cancel }
      })
    }
    return undefined
  }

  isWorking(uploadId: string): boolean {
    return this.entries.get(uploadId)?.working === true
  }

  /** Pauses idle expiry while this entry does I/O; `settle` resumes or ends it. */
  begin(uploadId: string): void {
    const entry = this.entries.get(uploadId)
    if (!entry) {
      return
    }
    clearTimeout(entry.ttlTimer)
    entry.ttlTimer = undefined
    entry.expiresAt = Number.POSITIVE_INFINITY
    entry.working = true
  }

  /**
   * After the I/O `begin` paused for has settled: `idle` restarts a full idle period, `done` ends
   * the entry. Returns true when it was retired meanwhile; it is gone now, for the caller to undo.
   */
  settle(uploadId: string, next: 'idle' | 'done'): boolean {
    const entry = this.entries.get(uploadId)
    if (!entry) {
      return false
    }
    entry.working = false
    if (entry.retired || next === 'done') {
      this.delete(uploadId)
      return entry.retired
    }
    entry.expiresAt = Date.now() + this.options.ttlMs
    entry.ttlTimer = this.scheduleExpiry(uploadId)
    return false
  }

  /**
   * Ends an entry for its caller. Returns true when it is gone now, for the caller to undo; an entry
   * mid-I/O instead stays retired until `settle`, so its slot and protection outlast that I/O.
   */
  retire(uploadId: string): boolean {
    const entry = this.entries.get(uploadId)
    if (!entry || entry.retired) {
      return false
    }
    if (entry.working) {
      entry.retired = true
      return false
    }
    this.delete(uploadId)
    return true
  }

  delete(uploadId: string): T | undefined {
    const entry = this.entries.get(uploadId)
    if (!entry) {
      return undefined
    }
    clearTimeout(entry.ttlTimer)
    this.entries.delete(uploadId)
    entry.replacement?.resume()
    return entry.value
  }

  clear(): void {
    for (const uploadId of this.entries.keys()) {
      this.delete(uploadId)
    }
  }

  private expire(uploadId: string): void {
    const value = this.delete(uploadId)
    if (value !== undefined) {
      this.options.onExpire?.(value)
    }
  }

  private pruneExpired(now = Date.now()): void {
    for (const [uploadId, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.expire(uploadId)
      }
    }
  }

  private scheduleExpiry(uploadId: string): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => this.expire(uploadId), this.options.ttlMs)
    if (typeof timer === 'object' && 'unref' in timer) {
      timer.unref()
    }
    return timer
  }
}

export function nextChunkedUploadLength(
  upload: { expectedLength: number; receivedLength: number },
  offset: number,
  chunkLength: number,
  messages: { outOfOrder: string; exceeded: string }
): number {
  if (offset !== upload.receivedLength) {
    throw new Error(messages.outOfOrder)
  }
  const nextLength = upload.receivedLength + chunkLength
  if (nextLength > upload.expectedLength) {
    throw new Error(messages.exceeded)
  }
  return nextLength
}
