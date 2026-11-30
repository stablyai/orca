import { BoundedMap } from '../../../shared/collections/bounded-map'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { AgentSessionPreparedImageSource } from '../../../shared/agent-session/agent-session-attachment-upload'
import { parseFittedAttachmentStorePath } from './agent-session-attachment-references'

export type PreparedImage = { path: string; sha256: string }

/** Private copies have no saved-message claims. A provider read and a sweep cannot overlap. */
export class AgentSessionFittedImageUploads {
  private readonly prepared = new BoundedMap<string, PreparedImage>({ maxEntries: 512 })
  private readonly verified = new BoundedMap<string, { path: string; version: string }>({
    maxEntries: 512
  })
  private readonly readers = new Map<string, number>()
  private readonly sweeping = new Set<string>()
  private readonly committing = new Map<string, Promise<void>>()

  constructor(private readonly root: string) {}

  trackCommit<T>(
    preparedFor: { sessionId: string; path: string } | undefined,
    run: () => Promise<T>
  ): Promise<T> {
    if (!preparedFor) {
      return run()
    }
    const key = `${preparedFor.sessionId}\0${preparedFor.path}`
    const promise = run()
    const settled = promise.then(
      () => undefined,
      () => undefined
    )
    this.committing.set(key, settled)
    void settled.finally(() => {
      if (this.committing.get(key) === settled) {
        this.committing.delete(key)
      }
    })
    return promise
  }

  async findAfterCommit(
    sessionId: string,
    source: string,
    signal?: AbortSignal
  ): Promise<PreparedImage | undefined> {
    const pending = this.committing.get(`${sessionId}\0${source}`)
    if (pending) {
      await waitForPromiseWithSignal(pending, signal).catch(() => {
        signal?.throwIfAborted()
      })
    }
    return this.find(sessionId, source)
  }

  remember(sessionId: string, source: AgentSessionPreparedImageSource, path: string): void {
    this.prepared.set(`${sessionId}\0${source.path}`, { path, sha256: source.sha256 })
  }

  find(sessionId: string, source: string): PreparedImage | undefined {
    return this.prepared.get(`${sessionId}\0${source}`)
  }

  findVerified(source: string): { path: string; version: string } | undefined {
    return this.verified.get(source)
  }

  rememberVerified(source: string, path: string, version: string): void {
    this.verified.set(source, { path, version })
  }

  hasReaders(id: string): boolean {
    return this.readers.has(id)
  }

  hold(path: string): (() => void) | undefined {
    const id = parseFittedAttachmentStorePath(this.root, path)?.uploadId
    if (!id || this.sweeping.has(id)) {
      return undefined
    }
    this.readers.set(id, (this.readers.get(id) ?? 0) + 1)
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      const remaining = this.readers.get(id)! - 1
      if (remaining === 0) {
        this.readers.delete(id)
      } else {
        this.readers.set(id, remaining)
      }
    }
  }

  async sweep(id: string, remove: () => Promise<void>): Promise<boolean> {
    if (this.readers.has(id) || this.sweeping.has(id)) {
      return false
    }
    this.sweeping.add(id)
    try {
      await remove()
      return true
    } finally {
      this.sweeping.delete(id)
    }
  }
}
