import { BoundedMap } from '../../../shared/collections/bounded-map'
import { parseFittedAttachmentStorePath } from './agent-session-attachment-references'

/** Private copies have no saved-message claims. A provider read and a sweep cannot overlap. */
export class AgentSessionFittedImageUploads {
  private readonly verified = new BoundedMap<string, { path: string; version: string }>({
    maxEntries: 512
  })
  private readonly readers = new Map<string, number>()
  private readonly sweeping = new Set<string>()

  constructor(private readonly root: string) {}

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
