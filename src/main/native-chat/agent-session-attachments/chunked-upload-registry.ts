import { randomUUID } from 'node:crypto'

type RegistryEntry<T> = {
  value: T
  optional: boolean
  expiresAt: number
  ttlTimer: ReturnType<typeof setTimeout>
}

export type ChunkedUploadRegistryOptions<T> = {
  maxConcurrent: number
  maxOptional?: number
  /** Reset idle expiry on every touch. */
  ttlMs: number
  tooManyMessage: string
  notFoundMessage: string
  /** Expiry only, not explicit deletion. */
  onExpire?: (value: T) => void
}

/** Bound uploads and expire idle slots so disappeared clients cannot reserve them forever. */
export class ChunkedUploadRegistry<T> {
  private readonly entries = new Map<string, RegistryEntry<T>>()
  private optionalCount = 0

  constructor(private readonly options: ChunkedUploadRegistryOptions<T>) {}

  get size(): number {
    return this.entries.size
  }

  create(build: (uploadId: string) => T, optional = false): string {
    this.pruneExpired()
    const atCapacity = optional
      ? this.optionalCount >= (this.options.maxOptional ?? 0)
      : this.entries.size - this.optionalCount >= this.options.maxConcurrent
    if (atCapacity) {
      throw new Error(this.options.tooManyMessage)
    }
    const uploadId = randomUUID()
    this.entries.set(uploadId, {
      value: build(uploadId),
      optional,
      expiresAt: Date.now() + this.options.ttlMs,
      ttlTimer: this.scheduleExpiry(uploadId)
    })
    if (optional) {
      this.optionalCount++
    }
    return uploadId
  }

  require(uploadId: string): T {
    this.pruneExpired()
    const entry = this.entries.get(uploadId)
    if (!entry) {
      throw new Error(this.options.notFoundMessage)
    }
    return entry.value
  }

  peek(uploadId: string): T | undefined {
    this.pruneExpired()
    return this.entries.get(uploadId)?.value
  }

  has(uploadId: string): boolean {
    return this.entries.has(uploadId)
  }

  touch(uploadId: string): void {
    const entry = this.entries.get(uploadId)
    if (!entry) {
      return
    }
    clearTimeout(entry.ttlTimer)
    entry.expiresAt = Date.now() + this.options.ttlMs
    entry.ttlTimer = this.scheduleExpiry(uploadId)
  }

  delete(uploadId: string): T | undefined {
    const entry = this.entries.get(uploadId)
    if (!entry) {
      return undefined
    }
    clearTimeout(entry.ttlTimer)
    this.entries.delete(uploadId)
    if (entry.optional) {
      this.optionalCount--
    }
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
