// Per-taker cache of awaiting questions held by open outgoing local child requests, so older-first,
// newest-first, mixed-age settlements and repeated stopped observations stay O(newly unheld).
import type { OrchestrationDb } from '../../db/orchestration-db'
import { awaitingQuestions, type AwaitingQuestionEntry } from './question-reconcile'

export type ChildHoldEntry = {
  childSeq: number
  allHeld: boolean
  /** Held entries sorted ascending by sequence so frontier drops pop in O(newly unheld). */
  held: AwaitingQuestionEntry[]
}

export class QuestionChildHoldCache {
  private readonly heldByTaker = new Map<string, ChildHoldEntry>()
  private readonly pendingUnheld = new Map<string, AwaitingQuestionEntry[]>()
  private readonly generations = new Map<string, number>()

  constructor(private readonly db: OrchestrationDb) {}

  delete(taker: string): void {
    this.heldByTaker.delete(taker)
    this.pendingUnheld.delete(taker)
    this.generations.set(taker, (this.generations.get(taker) ?? 0) + 1)
  }

  /** Drops all cached state and generation bookkeeping once `taker` has no awaiting questions. */
  clear(taker: string): void {
    this.heldByTaker.delete(taker)
    this.pendingUnheld.delete(taker)
    this.generations.delete(taker)
  }

  /** True when `party` is all-held on open children, so a stopped observation cannot release it. */
  skipsStoppedObservation(party: string): boolean {
    return this.heldByTaker.get(party)?.allHeld === true && !this.pendingUnheld.has(party)
  }

  /** Loads the slice to decide for `taker`: either newly released entries, or a fresh DB read. */
  loadSlice(
    taker: string
  ): { unheld: AwaitingQuestionEntry[]; cache: ChildHoldEntry | null; generation: number } | null {
    const generation = this.generations.get(taker) ?? 0
    const queued = this.pendingUnheld.get(taker)
    if (queued !== undefined) {
      this.pendingUnheld.delete(taker)
      return { unheld: queued, cache: this.heldByTaker.get(taker) ?? null, generation }
    }
    const entries = awaitingQuestions(this.db, taker)
    if (entries.length === 0) {
      return null
    }
    const openSeq = taker.startsWith('session:')
      ? this.db.latestOpenOutgoingLocalBotRequestSequence(taker.slice('session:'.length))
      : null
    if (openSeq === null) {
      this.heldByTaker.delete(taker)
      return { unheld: entries, cache: null, generation }
    }
    const held: AwaitingQuestionEntry[] = []
    const unheld: AwaitingQuestionEntry[] = []
    for (const entry of entries) {
      if (entry.sequence !== null && entry.sequence < openSeq) {
        held.push(entry)
      } else {
        unheld.push(entry)
      }
    }
    held.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
    const cache: ChildHoldEntry | null =
      held.length > 0 ? { childSeq: openSeq, allHeld: unheld.length === 0, held } : null
    if (cache) {
      this.heldByTaker.set(taker, cache)
    } else {
      this.heldByTaker.delete(taker)
    }
    return { unheld, cache, generation }
  }

  /** Advances the hold frontier when a child settles; returns whether `taker` needs a decision. */
  onChildSettled(sessionId: string, sequence: number | null): boolean {
    const taker = `session:${sessionId}`
    const cache = this.heldByTaker.get(taker)
    if (!cache || sequence === null) {
      this.delete(taker)
      return true
    }
    if (sequence < cache.childSeq) {
      return false
    }
    const nextOpenSeq = this.db.latestOpenOutgoingLocalBotRequestSequence(sessionId)
    const released: AwaitingQuestionEntry[] = []
    while (cache.held.length > 0) {
      const last = cache.held.at(-1)!
      if (nextOpenSeq !== null && last.sequence !== null && last.sequence < nextOpenSeq) {
        break
      }
      released.push(cache.held.pop()!)
    }
    if (released.length === 0 && nextOpenSeq !== null && !this.pendingUnheld.has(taker)) {
      cache.childSeq = nextOpenSeq
      return false
    }
    if (released.length > 0) {
      const prev = this.pendingUnheld.get(taker)
      if (prev) {
        for (const item of released) {
          prev.push(item)
        }
      } else {
        this.pendingUnheld.set(taker, released)
      }
    }
    if (cache.held.length === 0 || nextOpenSeq === null) {
      this.heldByTaker.delete(taker)
    } else {
      cache.childSeq = nextOpenSeq
      cache.allHeld = false
    }
    return true
  }

  /** Snapshots live cache + pending unheld before `forget` clears maps, avoiding quadratic copies. */
  takeLive(
    taker: string,
    remaining: readonly AwaitingQuestionEntry[],
    generation: number
  ): {
    cache: ChildHoldEntry | null
    nextPending: AwaitingQuestionEntry[]
    preservePending: boolean
  } {
    if ((this.generations.get(taker) ?? 0) !== generation) {
      return {
        cache: null,
        nextPending: remaining.length > 0 ? [...remaining] : [],
        preservePending: false
      }
    }
    const queuedMore = this.pendingUnheld.get(taker)
    const cache = this.heldByTaker.get(taker) ?? null
    if (!queuedMore) {
      return {
        cache,
        nextPending: remaining.length > 0 ? [...remaining] : [],
        preservePending: cache !== null
      }
    }
    if (remaining.length === 0) {
      return { cache, nextPending: queuedMore, preservePending: true }
    }
    for (const item of remaining) {
      queuedMore.push(item)
    }
    return { cache, nextPending: queuedMore, preservePending: true }
  }

  restore(
    taker: string,
    cache: ChildHoldEntry | null,
    nextPending: AwaitingQuestionEntry[],
    preservePending: boolean
  ): void {
    if (cache) {
      this.heldByTaker.set(taker, { ...cache, allHeld: nextPending.length === 0 })
    } else {
      this.heldByTaker.delete(taker)
    }
    if (preservePending && nextPending.length > 0) {
      this.pendingUnheld.set(taker, nextPending)
    } else {
      this.pendingUnheld.delete(taker)
    }
  }
}
