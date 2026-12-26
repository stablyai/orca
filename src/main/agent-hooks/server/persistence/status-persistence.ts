import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { launchTokenHash } from '#shared/agent-hook-listener/transport/agent-hook-spool'
import { nextRetryDelayMs } from '../../../sqlite/row-cache/row-cache-failure'
import type { AgentExitEvidence } from '../exits/agent-exit-evidence'
import type { LaunchAuthority } from '../panes/launch-authority'
import type { LastStatusDocument } from './last-status-document'
import { STATUS_FLUSH_BUSY_TIMEOUT_MS } from './last-status-file'
import { rowsOf } from './last-status-saved-rows'
import { LastStatusStore } from './last-status-store'
import { noteRestoredStateEdge, type RestoredStateEdges } from './restored-state-edges'
import type { RevisionedMap } from './revisioned-map'

// Saved status only seeds the "restored, unconfirmed" view after a restart, so routine saves can
// wait minutes; authority changes bypass the window and quit, hook-disable and stop flush now.
export const STATUS_PERSIST_MIN_INTERVAL_MS = 3 * 60_000

// Coalesces many agents' turn edges into one save; a crash loses at most this window of them.
export const STATUS_TURN_EDGE_PERSIST_INTERVAL_MS = 1_000

// A failed save (often another connection's lock) retries on its own short backoff.
export const STATUS_PERSIST_RETRY_MIN_MS = 1_000

export const STATUS_PERSIST_RETRY_MAX_MS = 30_000

/** Decides when the last-status rows are saved, and saves only what changed. */
export class StatusPersistence {
  // Without a path, persistence is disabled and replay remains in memory.
  private path: string | null = null

  private readonly dirtyKeys = new Set<string>()
  private readonly removedKeys = new Set<string>()
  /** Panes whose row names a launch its agent has not reported under yet. */
  private readonly unheardLaunches = new Set<string>()
  private readonly edges: RestoredStateEdges = { authority: 0, turnKeys: new Set() }

  private store: LastStatusStore | null = null
  private storePath: string | null = null

  private timer: ReturnType<typeof setTimeout> | null = null
  private dueAt = 0
  private failing = false
  private retryDelayMs = 0
  private retryAt = 0

  private savedExitRevision = -1
  private savedAuthorityFingerprint: string | null = null
  private lastSaveStartedAt = Number.NEGATIVE_INFINITY
  // The 3-minute batch runs off its own clock, so frequent turn-edge saves never postpone it.
  private lastFullSaveStartedAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly parts: {
      statusHooksEnabled: () => boolean
      authority: LaunchAuthority
      exits: RevisionedMap<string, AgentExitEvidence>
      document: LastStatusDocument
    }
  ) {}

  get filePath(): string | null {
    return this.path
  }

  setFilePath(path: string | null): void {
    this.path = path
  }

  /** Whether changes are recorded for a save; false until a usable store opens. */
  savesChanges(): boolean {
    return this.store?.isDisabled === false
  }

  get isPending(): boolean {
    return this.timer !== null
  }

  noteRow(
    key: string,
    before: AgentHookEventPayload | undefined,
    after: AgentHookEventPayload | undefined
  ): void {
    if (this.savesChanges()) {
      this.dirtyKeys.add(key)
      if (!after) {
        this.removedKeys.add(key)
      }
    }
    const heardBefore = this.unheardLaunches.has(key) ? undefined : before?.launchToken
    const heardNow = this.noteHeardLaunch(key, heardBefore, after?.launchToken)
    noteRestoredStateEdge(this.edges, key, before, after, heardBefore !== heardNow)
  }

  /** The row's launch, once its agent has reported under it; a seeded or restarted one has not. */
  private noteHeardLaunch(key: string, heardBefore?: string, token?: string): string | undefined {
    const stored = this.parts.authority.tokenHashes.get(key)
    // An unchanged heard launch is rehashed only when its commitment went.
    if (token && !(token === heardBefore && stored) && launchTokenHash(token) !== stored) {
      this.unheardLaunches.add(key)
      return undefined
    }
    this.unheardLaunches.delete(key)
    return token
  }

  markDirty(paneKey: string): void {
    this.dirtyKeys.add(paneKey)
  }

  // Leading-edge throttling prevents event streams from postponing writes indefinitely (#26720).
  schedule(): void {
    if (!this.path) {
      return
    }
    const now = Date.now()
    // Persist authority changes immediately to preserve spool replay filtering after a crash.
    const urgent = this.authorityFingerprint() !== this.savedAuthorityFingerprint
    // A restart that skips quit restores a reattached agent's turn from disk, so a turn edge
    // saves within a second; coalescing keeps many agents' edges to one write.
    // A wall-clock rollback must not defer persistence indefinitely.
    const throttledAt = urgent
      ? now
      : this.edges.turnKeys.size > 0
        ? Math.min(
            this.lastSaveStartedAt + STATUS_TURN_EDGE_PERSIST_INTERVAL_MS,
            now + STATUS_TURN_EDGE_PERSIST_INTERVAL_MS
          )
        : Math.min(
            this.lastFullSaveStartedAt + STATUS_PERSIST_MIN_INTERVAL_MS,
            now + STATUS_PERSIST_MIN_INTERVAL_MS
          )
    // After a failed save every attempt, urgent or not, waits for the short retry backoff.
    const dueAt = this.retryAt > now ? this.retryAt : throttledAt
    if (this.timer) {
      if (dueAt >= this.dueAt) {
        return
      }
      clearTimeout(this.timer)
    }
    this.dueAt = Math.max(dueAt, now)
    this.timer = setTimeout(() => {
      this.timer = null
      this.run()
    }, this.dueAt - now)
    // Quit flushes synchronously; this timer must not keep the runtime alive.
    if (typeof this.timer.unref === 'function') {
      this.timer.unref()
    }
  }

  /** Quit, stop and hook-disable: one bounded lock wait, then the failure is reported. */
  flushSync(): boolean {
    // Never overwrite last-status.db with an empty snapshot when hooks are disabled and unhydrated.
    if (!this.parts.statusHooksEnabled() && !this.timer) {
      return true
    }
    this.cancelTimer()
    if (!this.path) {
      return true
    }
    return this.run(STATUS_FLUSH_BUSY_TIMEOUT_MS, true)
  }

  /** Writes only changed rows; a failure (including a held lock) retries with backoff. Between
   *  batches, a save for turn edges alone writes only the edged panes' rows. */
  run(busyTimeoutMs = 0, flush = false): boolean {
    const store = this.openStore()
    if (!store) {
      return true
    }
    if (store.isDisabled) {
      this.clearDebt()
      // Nothing reaches disk this session; flush callers must not read that as saved.
      return false
    }
    const now = Date.now()
    const fingerprint = this.authorityFingerprint()
    const turnOnly =
      !flush &&
      this.edges.turnKeys.size > 0 &&
      fingerprint === this.savedAuthorityFingerprint &&
      now < this.lastFullSaveStartedAt + STATUS_PERSIST_MIN_INTERVAL_MS &&
      now >= this.lastFullSaveStartedAt
    this.lastSaveStartedAt = now
    if (turnOnly) {
      return this.runTurnEdges(store, busyTimeoutMs)
    }
    this.lastFullSaveStartedAt = now
    try {
      const keys = new Set([...this.dirtyKeys, ...this.parts.authority.dirtyPaneKeys])
      let exitsDirty = this.savedExitRevision !== this.parts.exits.revision
      for (const expired of this.parts.document.expiry.takeDue(Date.now())) {
        const separator = expired.indexOf('\0')
        if (expired.startsWith('exit\0')) {
          exitsDirty = true
          this.savedExitRevision = -1
        } else {
          keys.add(expired.slice(separator + 1))
        }
      }
      for (const key of keys) {
        this.dirtyKeys.add(key)
      }
      const file = this.parts.document.build([...keys], exitsDirty)
      const changes = new Map<string, string | null>()
      for (const key of keys) {
        changes.set(`entry\0${key}`, null)
        changes.set(`commitment\0${key}`, null)
      }
      if (exitsDirty) {
        changes.set('exits\0', null)
      }
      for (const row of rowsOf(file)) {
        changes.set(row.key, row.json)
      }
      const reinsertKeys = new Set([...this.removedKeys].map((key) => `entry\0${key}`))
      store.patch(changes, () => this.parts.document.build(), busyTimeoutMs, reinsertKeys)
      this.dirtyKeys.clear()
      this.removedKeys.clear()
      this.parts.authority.markSaved()
      this.parts.exits.dirtyKeys.clear()
      this.savedExitRevision = this.parts.exits.revision
      this.edges.turnKeys.clear()
    } catch (err) {
      // The batch stays owed, so its retry is a full save even right after the last good one.
      this.lastFullSaveStartedAt = Number.NEGATIVE_INFINITY
      return this.retryAfter(err)
    }
    // Only a committed save can stand in for the authority it carries.
    this.savedAuthorityFingerprint = fingerprint
    return this.settle()
  }

  /** The edged panes' rows only; every other dirty row stays pending for the batch. */
  private runTurnEdges(store: LastStatusStore, busyTimeoutMs: number): boolean {
    const keys = [...this.edges.turnKeys]
    try {
      const changes = new Map<string, string | null>()
      for (const key of keys) {
        changes.set(`entry\0${key}`, null)
        changes.set(`commitment\0${key}`, null)
      }
      for (const row of rowsOf(this.parts.document.build(keys, false))) {
        changes.set(row.key, row.json)
      }
      const reinsertKeys = new Set(
        keys.filter((key) => this.removedKeys.has(key)).map((key) => `entry\0${key}`)
      )
      store.patch(changes, () => this.parts.document.build(), busyTimeoutMs, reinsertKeys)
      for (const key of keys) {
        this.edges.turnKeys.delete(key)
        this.dirtyKeys.delete(key)
        this.removedKeys.delete(key)
      }
    } catch (err) {
      return this.retryAfter(err)
    }
    const settled = this.settle()
    // The batch still owes the rows this save skipped.
    this.schedule()
    return settled
  }

  private retryAfter(err: unknown): false {
    this.reportFailure(err)
    this.retryDelayMs = nextRetryDelayMs(this.retryDelayMs, {
      minMs: STATUS_PERSIST_RETRY_MIN_MS,
      maxMs: STATUS_PERSIST_RETRY_MAX_MS
    })
    this.retryAt = Date.now() + this.retryDelayMs
    // Retry even if no later mutation arrives.
    this.schedule()
    return false
  }

  private settle(): true {
    this.failing = false
    this.retryDelayMs = 0
    this.retryAt = 0
    return true
  }

  private clearDebt(): void {
    this.edges.turnKeys.clear()
    this.dirtyKeys.clear()
    this.removedKeys.clear()
    this.parts.authority.markSaved()
    this.parts.exits.dirtyKeys.clear()
  }

  close(): void {
    this.unheardLaunches.clear()
    this.clearDebt()
    this.cancelTimer()
    this.store?.close()
    this.store = null
    this.storePath = null
    this.parts.document.expiry.clear()
    this.savedExitRevision = -1
    this.lastSaveStartedAt = Number.NEGATIVE_INFINITY
    this.savedAuthorityFingerprint = null
    this.lastFullSaveStartedAt = Number.NEGATIVE_INFINITY
    this.failing = false
    this.retryDelayMs = 0
    this.retryAt = 0
  }

  openStore(): LastStatusStore | null {
    const filePath = this.path
    if (!filePath) {
      return null
    }
    if (!this.store || this.storePath !== filePath) {
      this.store?.close()
      this.store = new LastStatusStore(filePath)
      this.storePath = filePath
    }
    return this.store
  }

  /** Revision counters and live tokens avoid per-event hashing or serialization. */
  private authorityFingerprint(): string {
    return `${this.parts.authority.revision}:${this.edges.authority}`
  }

  private cancelTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private reportFailure(err: unknown): void {
    if (!this.failing) {
      console.warn('[agent-hooks] failed to save agent status:', err)
    }
    this.failing = true
  }
}
