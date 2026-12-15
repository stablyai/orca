import { readFile, truncate, unlink, writeFile } from 'node:fs/promises'
import type { ProviderRelayFailure } from '../protocol/daemon-provider-relay-protocol'

const SPILL_READ_ATTEMPTS = 3

export type ProviderRelayLineFailure = Exclude<ProviderRelayFailure, 'spool-unreadable'>

export type LineReaderOptions = {
  /** Private scratch file for one unfinished line; removed once the line completes. */
  spillPath: string
  /** `bytes` is the line's UTF-8 size, so the spool charges what it really holds. */
  onLine: (line: string, bytes: number) => void
  /** True while disk work is in flight; the owner stops reading stdout meanwhile. */
  onBusy: (busy: boolean) => void
  spillBytes?: number
  /** Test seam; defaults to RELAY_LINE_MAX_BYTES. */
  maxLineBytes?: number
  onLargeLine?: (bytes: number) => void
  /**
   * A line was too large, or could not be read back, decoded or recorded. Skipping it would leave
   * the chat waiting on a message that never comes, so the reader stops and the owner ends the agent.
   */
  onFailed: (reason: ProviderRelayLineFailure) => void
}

/**
 * Manages the scratch file for a single long stdout line so memory stays bounded while reading.
 * If disk writes fail, tracks `broken` so the caller keeps remaining chunks in memory instead.
 */
export class ProviderRelaySpillFile {
  /** Bytes known to be whole in the spill file; a torn append past this is ignored. */
  bytes = 0
  broken = false
  /** Removal of the previous spill file. The next append waits for it before writing. */
  private cleanup: Promise<void> | null = null

  constructor(private readonly path: string) {}

  async append(chunk: Buffer, isDisposed: () => boolean): Promise<boolean> {
    if (this.broken) {
      return false
    }
    const pendingCleanup = this.cleanup
    if (pendingCleanup !== null) {
      await pendingCleanup
      if (this.cleanup === pendingCleanup) {
        this.cleanup = null
      }
      if (this.broken || isDisposed()) {
        return false
      }
    }
    try {
      await writeFile(this.path, chunk, {
        mode: 0o600,
        flag: this.bytes === 0 ? 'w' : 'a'
      })
      this.bytes += chunk.length
      if (isDisposed()) {
        await this.unlink()
      }
      return true
    } catch {
      this.broken = true
      await truncate(this.path, this.bytes).catch(() => {})
      if (isDisposed()) {
        await this.unlink()
      }
      return false
    }
  }

  async readAll(): Promise<Buffer | null> {
    if (this.bytes === 0) {
      return Buffer.alloc(0)
    }
    for (let attempt = 0; attempt < SPILL_READ_ATTEMPTS; attempt++) {
      try {
        return await readFile(this.path)
      } catch {}
    }
    return null
  }

  reset(unlinkIfWritten = false): void {
    const hadBytes = this.bytes > 0
    this.bytes = 0
    this.broken = false
    if (unlinkIfWritten && hadBytes) {
      const prev = this.cleanup
      this.cleanup = prev ? prev.then(() => this.unlink()) : this.unlink()
    }
  }

  async unlink(): Promise<void> {
    await unlink(this.path).catch(() => {})
  }
}
