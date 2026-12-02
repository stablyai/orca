// Per-taker cache of awaiting questions held by outgoing local child requests, so older-first,
// newest-first, mixed-age settlements and repeated stopped observations stay O(newly unheld).
import type { OrchestrationDb } from '../../db/orchestration-db'
import { outgoingLocalBotRequestHold } from '../../db/bot-requests/bot-request-open-holds'
import { awaitingQuestions, type AwaitingQuestionEntry } from './question-reconcile'

export type ChildHoldEntry = {
  childSeq: number
  unreadHeld: boolean
  allHeld: boolean
  sawRunning: boolean
  /** Held entries sorted ascending by sequence so frontier drops pop in O(newly unheld). */
  held: AwaitingQuestionEntry[]
}

export class QuestionChildHoldCache {
  private readonly heldByTaker = new Map<string, ChildHoldEntry>()
  private readonly pendingUnheld = new Map<string, AwaitingQuestionEntry[]>()

  constructor(private readonly db: OrchestrationDb) {}

  get(taker: string): ChildHoldEntry | undefined {
    return this.heldByTaker.get(taker)
  }

  delete(taker: string): void {
    this.heldByTaker.delete(taker)
    this.pendingUnheld.delete(taker)
  }

  /** Returns whether `party` is stopped-skippable (all questions held with no running transition). */
  onPartyObserved(party: string, running: boolean): boolean {
    const cache = this.heldByTaker.get(party)
    if (running) {
      if (cache?.unreadHeld) {
        cache.sawRunning = true
      }
      return true
    }
    if (cache?.allHeld && !cache.sawRunning) {
      return true
    }
    if (cache?.sawRunning) {
      this.delete(party)
    }
    return false
  }

  /** Loads the slice to decide for `taker`: either newly released entries, or a fresh DB read. */
  loadSlice(
    taker: string
  ): { unheld: AwaitingQuestionEntry[]; cache: ChildHoldEntry | null } | null {
    const queued = this.pendingUnheld.get(taker)
    if (queued !== undefined) {
      this.pendingUnheld.delete(taker)
      return { unheld: queued, cache: this.heldByTaker.get(taker) ?? null }
    }
    const entries = awaitingQuestions(this.db, taker)
    if (entries.length === 0) {
      return null
    }
    const sessionId = taker.startsWith('session:') ? taker.slice('session:'.length) : null
    let minSeq: number | null = null
    let maxSeq: number | null = null
    for (const { sequence } of entries) {
      if (sequence !== null) {
        minSeq = minSeq === null || sequence < minSeq ? sequence : minSeq
        maxSeq = maxSeq === null || sequence > maxSeq ? sequence : maxSeq
      }
    }
    const hold =
      sessionId && minSeq !== null
        ? outgoingLocalBotRequestHold(this.db, sessionId, minSeq, maxSeq!)
        : { holdSeq: null, openSeq: null, unreadHeld: false }
    if (hold.holdSeq === null) {
      this.heldByTaker.delete(taker)
      return { unheld: entries, cache: null }
    }
    const held: AwaitingQuestionEntry[] = []
    const unheld: AwaitingQuestionEntry[] = []
    for (const entry of entries) {
      if (entry.sequence !== null && entry.sequence < hold.holdSeq) {
        held.push(entry)
      } else {
        unheld.push(entry)
      }
    }
    held.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
    const cache: ChildHoldEntry | null =
      held.length > 0
        ? {
            childSeq: hold.holdSeq,
            unreadHeld: hold.unreadHeld,
            allHeld: unheld.length === 0,
            sawRunning: false,
            held
          }
        : null
    if (cache) {
      this.heldByTaker.set(taker, cache)
    } else {
      this.heldByTaker.delete(taker)
    }
    return { unheld, cache }
  }

  /** Advances the hold frontier when a child settles; returns whether `taker` needs a decision. */
  onChildSettled(
    sessionId: string,
    sequence: number | null
  ): { wake: boolean; watchMailboxes: boolean } {
    const taker = `session:${sessionId}`
    const cache = this.heldByTaker.get(taker)
    if (!cache || sequence === null) {
      this.delete(taker)
      return { wake: true, watchMailboxes: false }
    }
    if (sequence < cache.childSeq) {
      return { wake: false, watchMailboxes: false }
    }
    const minSeq = cache.held[0]?.sequence ?? 0
    const maxSeq = cache.held.at(-1)?.sequence ?? minSeq
    const next = outgoingLocalBotRequestHold(this.db, sessionId, minSeq, maxSeq)
    const released: AwaitingQuestionEntry[] = []
    while (cache.held.length > 0) {
      const last = cache.held.at(-1)!
      if (next.holdSeq !== null && last.sequence !== null && last.sequence < next.holdSeq) {
        break
      }
      released.push(cache.held.pop()!)
    }
    if (released.length === 0 && next.holdSeq !== null) {
      cache.childSeq = next.holdSeq
      cache.unreadHeld = next.unreadHeld
      cache.sawRunning = false
      return { wake: false, watchMailboxes: next.unreadHeld }
    }
    if (released.length > 0) {
      const prev = this.pendingUnheld.get(taker)
      this.pendingUnheld.set(taker, prev ? [...prev, ...released] : released)
    }
    if (cache.held.length === 0 || next.holdSeq === null) {
      this.heldByTaker.delete(taker)
    } else {
      cache.childSeq = next.holdSeq
      cache.unreadHeld = next.unreadHeld
      cache.allHeld = false
      cache.sawRunning = false
    }
    return { wake: true, watchMailboxes: false }
  }

  /** Snapshots live cache + pending unheld before `forget` clears maps, then restores if still held. */
  takeLive(
    taker: string,
    remaining: readonly AwaitingQuestionEntry[]
  ): {
    cache: ChildHoldEntry | null
    nextPending: AwaitingQuestionEntry[]
  } {
    const queuedMore = this.pendingUnheld.get(taker)
    const cache = this.heldByTaker.get(taker) ?? null
    const nextPending =
      remaining.length > 0 || queuedMore ? [...remaining, ...(queuedMore ?? [])] : []
    return { cache, nextPending }
  }

  restore(taker: string, cache: ChildHoldEntry, nextPending: AwaitingQuestionEntry[]): void {
    this.heldByTaker.set(taker, { ...cache, allHeld: nextPending.length === 0 })
    if (nextPending.length > 0) {
      this.pendingUnheld.set(taker, nextPending)
    }
  }
}
