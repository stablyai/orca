// The host object's unacknowledged erasure index writes (user-index.ts): queued by a director-native
// assign or an account's takeover of the host, sent by the alarm until the index has them.
import { directorConfig } from '../director-config'
import type { Env } from '../env'
import { metric } from '../metrics'
import {
  USER_INDEX_OWNER_KEY,
  USER_INDEX_PENDING_KEY,
  afterFailure,
  mergePending,
  type UserIndexOp,
  type UserIndexPending
} from '../user-index'

export class UserIndexQueue {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: Env
  ) {}

  pending(): Promise<UserIndexPending | undefined> {
    return this.storage.get<UserIndexPending>(USER_INDEX_PENDING_KEY)
  }

  // The user this object last queued an add for.
  indexedOwner(): Promise<string | undefined> {
    return this.storage.get<string>(USER_INDEX_OWNER_KEY)
  }

  // Only called with the director endpoints configured (DirectorPlacement.assign, HostOwnership.settle).
  // The marker first: stopped between the two writes, the owner stays unstamped and the next
  // assign queues the same writes again; the other order would lose them.
  async queue(
    relayHostId: string,
    userId: string,
    ops: Record<string, UserIndexOp>
  ): Promise<void> {
    const pending = await this.pending()
    await this.storage.put(
      USER_INDEX_PENDING_KEY,
      mergePending(pending, relayHostId, ops, Date.now())
    )
    await this.storage.put(USER_INDEX_OWNER_KEY, userId)
  }

  // From the alarm: sends what is pending and due; keeps what the index did not acknowledge.
  // Director off: nothing is read (a marker left from a time it was on waits for it).
  // Other events can run while the calls are out, so the marker is read again before the update
  // and an op queued meanwhile is never dropped.
  async flush(now: number): Promise<void> {
    if (!directorConfig(this.env)) {
      return
    }
    const pending = await this.pending()
    if (!pending || pending.retryAt > now) {
      return
    }
    const namespace = this.env.USER_HOSTS
    const acked: Record<string, UserIndexOp> = {}
    for (const [userId, op] of Object.entries(pending.ops)) {
      if (!namespace) {
        break
      }
      try {
        const index = namespace.get(namespace.idFromName(userId))
        await (op === 'add' ? index.add(pending.relayHostId) : index.remove(pending.relayHostId))
        acked[userId] = op
      } catch {
        // Retried below.
      }
    }
    const failed = Object.entries(pending.ops).some(([userId, op]) => acked[userId] !== op)
    metric(this.env, 'user_index', 1, failed ? (namespace ? 'retry' : 'unbound') : 'ok')
    const latest = await this.pending()
    if (!latest) {
      return
    }
    const remaining = Object.fromEntries(
      Object.entries(latest.ops).filter(
        ([userId, op]) => latest.relayHostId !== pending.relayHostId || acked[userId] !== op
      )
    )
    if (Object.keys(remaining).length === 0) {
      await this.storage.delete(USER_INDEX_PENDING_KEY)
      return
    }
    await this.storage.put(
      USER_INDEX_PENDING_KEY,
      failed ? afterFailure(latest, remaining, now) : { ...latest, ops: remaining }
    )
  }
}
