import { BoundedMap } from '../../../../shared/collections/bounded-map'
import type {
  CodexThreadSpawnSource,
  CodexThreadSpawnSources
} from '../codex-app-server-connection-types'

/** One shared server's threads' spawn sources: each read once, by whichever chat asks first. */
export class CodexThreadSpawnSourceCache implements CodexThreadSpawnSources {
  private readonly known = new BoundedMap<string, CodexThreadSpawnSource>({ maxEntries: 4_096 })
  private readonly reading = new Map<string, Promise<CodexThreadSpawnSource | undefined>>()

  get(threadId: string): CodexThreadSpawnSource | undefined {
    return this.known.get(threadId)
  }

  read(
    threadId: string,
    load: () => Promise<CodexThreadSpawnSource>
  ): Promise<CodexThreadSpawnSource | undefined> {
    const known = this.known.get(threadId)
    if (known !== undefined) {
      return Promise.resolve(known)
    }
    const pending = this.reading.get(threadId)
    if (pending) {
      // The chat that asked first may have left (its read refused): this one reads for itself.
      return pending.then((source) => (source === undefined ? this.read(threadId, load) : source))
    }
    // A failed read is not kept: the next reopen asks again.
    const read = load()
      .then(
        (source) => {
          this.known.set(threadId, source)
          return source
        },
        () => undefined
      )
      .finally(() => this.reading.delete(threadId))
    this.reading.set(threadId, read)
    return read
  }
}
