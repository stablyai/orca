import type { ShardChange } from './shard-state'
import type { DeviceChange } from './shard-storage'

export const COMMIT_WINDOW_MS = 200

// Groups every change made within a window into one commit. Memory already has the changes, so
// nothing that depends on them may leave the shard until `saved()` resolves.
export class ShardCommits {
  private changes: ShardChange[] = []
  private devices: DeviceChange[] = []
  private next: {
    promise: Promise<void>
    resolve: () => void
    reject: (error: unknown) => void
  } | null = null
  private last: Promise<void> = Promise.resolve()

  constructor(
    private readonly write: (changes: ShardChange[], devices: DeviceChange[]) => Promise<void>,
    // Called when a commit fails: memory is then ahead of storage and must be dropped.
    private readonly onFailure: (error: unknown) => void
  ) {}

  add(change: ShardChange): void {
    this.changes.push(change)
    this.schedule()
  }

  addDevice(change: DeviceChange): void {
    this.devices.push(change)
    this.schedule()
  }

  // Resolves once everything added so far is durable.
  saved(): Promise<void> {
    return this.next?.promise ?? this.last
  }

  private schedule(): void {
    if (!this.next) {
      this.next = Promise.withResolvers<void>()
      this.next.promise.catch(() => {})
      setTimeout(() => void this.flush(), COMMIT_WINDOW_MS)
    }
  }

  async flush(): Promise<void> {
    const { changes, devices, next } = this
    if (!next) {
      return
    }
    this.changes = []
    this.devices = []
    this.next = null
    this.last = next.promise
    try {
      await this.write(changes, devices)
      next.resolve()
    } catch (error) {
      next.reject(error)
      this.onFailure(error)
    }
  }
}
