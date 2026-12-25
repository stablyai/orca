// Dispatch rows a trigger said changed, read once the writing transaction ends and applied, in the
// order they changed, to every bot whose chats or workers they belong to.
import type { DispatchCreatorLink } from '../../runtime/orchestration/db/dispatch-context/dispatch-links-by-id'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { DispatchRowNotice } from '../../runtime/orchestration/db/worker-status-notice'
import type { BotDispatchPlacement } from './bot-chat-dispatches'

export type BotDispatchChangesDeps = {
  db: () => OrchestrationDb
  /** Catches kept placements up before a batch applies; the bots whose placement that changed. */
  prepare: () => Iterable<string>
  /** Each kept bot's placement. */
  placements: () => Iterable<readonly [botId: string, placement: BotDispatchPlacement]>
  placed: (botId: string, dispatchId: string) => void
  /** These bots' placements took a change (their bots hear of it); `unplaced`, the Dispatches that fit
   *  no kept bot (an unread bot may own them). */
  applied: (botIds: ReadonlySet<string>, unplaced: readonly string[]) => void
  /** These Dispatches' rows were deleted, and these workers': marks the bots they were part of to
   *  rebuild, and names them. */
  removed: (
    dispatchIds: ReadonlySet<string>,
    workerSessionIds: ReadonlySet<string>
  ) => ReadonlySet<string>
  /** A reset, or rows that could not be read: every bot rebuilds and hears of it. */
  unknown: () => void
}

export class BotDispatchChanges {
  private pending = new Set<string>()
  private removed = new Set<string>()
  private removedWorkers = new Set<string>()
  private reset = false
  private queued = false

  constructor(private readonly deps: BotDispatchChangesDeps) {}

  changed(...[dispatchId, change, workerSessionId]: Parameters<DispatchRowNotice>): void {
    if (dispatchId === null) {
      this.reset = true
    } else if (change === 'deleted') {
      // A placement can't take a row away in place, so its bot rebuilds, told once per batch.
      this.removed.add(dispatchId)
      if (workerSessionId) {
        this.removedWorkers.add(workerSessionId)
      }
    } else {
      this.pending.add(dispatchId)
    }
    if (!this.queued) {
      this.queued = true
      queueMicrotask(() => this.flush())
    }
  }

  private flush(): void {
    this.queued = false
    const ids = [...this.pending]
    this.pending = new Set()
    const { removed, removedWorkers, reset } = this
    this.removed = new Set()
    this.removedWorkers = new Set()
    this.reset = false
    if (reset) {
      this.deps.unknown()
      return
    }
    if (removed.size > 0) {
      this.deps.applied(this.deps.removed(removed, removedWorkers), [])
    }
    if (ids.length === 0) {
      return
    }
    const db = this.deps.db()
    let links: DispatchCreatorLink[]
    try {
      const byId = new Map(
        db.dispatchLinks.listDispatchLinksByIds(ids).map((link) => [link.id, link])
      )
      links = ids.flatMap((id) => byId.get(id) ?? [])
    } catch (error) {
      console.warn('[bots] could not read changed Dispatches', error)
      this.deps.unknown()
      return
    }
    const botIds = new Set(this.deps.prepare())
    const unplaced: string[] = []
    const placements = [...this.deps.placements()]
    for (const link of links) {
      let placed = false
      // A worker's own new Dispatch finds the worker its parent, earlier in this batch, just named.
      for (const [botId, placement] of placements) {
        const applied = placement.apply(db, link, (id) => this.deps.placed(botId, id))
        placed ||= applied !== 'none'
        if (applied === 'changed') {
          botIds.add(botId)
        }
      }
      if (!placed) {
        unplaced.push(link.id)
      }
    }
    this.deps.applied(botIds, unplaced)
  }
}
