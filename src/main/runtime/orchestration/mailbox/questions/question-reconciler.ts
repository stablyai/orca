// Runs the agent-question decision on every edge that can change it: a take, mail leaving a
// mailbox a taker was waiting on, a delivery pass or typed pointer ending, a Dispatch or worker
// start changing, a chat's status observed or closed, a terminal agent's phase, and the database
// opening. No timers: each edge decides with fresh facts, one decision per taker at a time.
import type { OrchestrationDb } from '../../db/orchestration-db'
import { listenForQuestionEdges, type QuestionEdge } from '../../db/messages/question-edges'
import {
  awaitingTakers,
  reconcileQuestionBatch,
  remoteAskTakers,
  rootCreatorSessionOfDispatch,
  takersLinkedTo,
  type AwaitingQuestionEntry,
  type QuestionNoticeWriter,
  type QuestionPartyFacts
} from './question-reconcile'
import { QuestionChildHoldCache } from './question-child-hold-cache'
import {
  decisionReadChanged,
  readDecisionFacts,
  type QuestionPartyReads
} from './question-party-facts'

export type QuestionReconcilerDeps = {
  reads: QuestionPartyReads
  /** The notice writer for these questions, with any wording facts read first. */
  notices(taker: string, messageIds: readonly string[]): Promise<QuestionNoticeWriter>
  /** The taker key of a chat or terminal agent, from a live session id or a pty. */
  sessionParty(sessionId: string): string
  terminalParty(ptyId: string): string | null
}

export class QuestionReconciler {
  /** Takers holding a question whose asker may be owed a notice. */
  private readonly awaiting = new Set<string>()
  /** Takers currently holding an unheld bot handoff that can depend on session-owned dispatches. */
  private readonly awaitingHandoff = new Set<string>()
  private readonly changingHandoff = new Set<string>()
  private readonly childHolds: QuestionChildHoldCache
  /** Linked workers (and their helpers), to the takers whose questions they were started for. */
  private readonly linked = new Map<string, Set<string>>()
  /** Mailboxes whose mail held a taker at its last decision. */
  private readonly watched = new Map<string, Set<string>>()
  private readonly queued = new Set<string>()
  /** Takers holding a question whose asker couldn't be verified yet, and the chats seen since. */
  private readonly unverified = new Set<string>()
  private readonly seenSinceUnverified = new Set<string>()
  /** What changed while each running decision read its facts (`party:`, `mailbox:`, `dispatch:`). */
  private readonly changing = new Set<Set<string>>()
  private readonly chains = new Map<string, Promise<void>>()

  constructor(
    private readonly db: OrchestrationDb,
    private readonly deps: QuestionReconcilerDeps
  ) {
    this.childHolds = new QuestionChildHoldCache(db)
  }

  /** Listens for the database's edges; `decide` picks the takers held from before to decide now. */
  start(decide: (taker: string) => boolean = () => true): () => void {
    const stop = listenForQuestionEdges((edge) => this.onEdge(edge))
    this.decideAll(decide)
    return stop
  }

  /** Every taker still awaiting: at open, when a chat host installs, and on pause or delete. */
  decideAll(decide: (taker: string) => boolean = () => true): void {
    for (const taker of awaitingTakers(this.db)) {
      if (decide(taker)) {
        this.childHolds.delete(taker)
        this.request(taker)
      }
    }
  }

  /** Invalidates and re-decides only one deleted or retired chat's taker without disturbing others. */
  requestForSession(sessionId: string): void {
    const taker = this.deps.sessionParty(sessionId)
    this.childHolds.delete(taker)
    this.changed(`party:${taker}`)
    if (this.awaiting.has(taker) || this.chains.has(taker)) {
      this.request(taker)
    }
    this.linked.get(taker)?.forEach((linkedTaker) => this.request(linkedTaker))
  }

  /** A chat's status was observed, or it closed (running false). */
  chatObserved(sessionId: string, running: boolean): void {
    // A /clear successor's first observation is when its asker becomes verifiable.
    if (this.unverified.size > 0 && !this.seenSinceUnverified.has(sessionId)) {
      this.seenSinceUnverified.add(sessionId)
      this.unverified.forEach((taker) => this.request(taker))
    }
    if (this.watching()) {
      this.partyChanged(this.deps.sessionParty(sessionId), running)
    }
  }

  terminalChanged(party: string | null, working: boolean): void {
    if (party && this.watching()) {
      this.partyChanged(party, working)
    }
  }

  /** Decides this taker's questions, after any decision already running for it. */
  request(taker: string): void {
    if (this.queued.has(taker)) {
      return
    }
    this.queued.add(taker)
    const next = (this.chains.get(taker) ?? Promise.resolve())
      .then(() => {
        this.queued.delete(taker)
        return this.decide(taker)
      })
      .catch((error: unknown) => {
        console.warn('[agent-questions] a question decision failed', error)
      })
    this.chains.set(taker, next)
    void next.then(() => {
      if (this.chains.get(taker) === next) {
        this.chains.delete(taker)
      }
    })
  }

  /** Resolves once every queued decision has run; tests and shutdown only. */
  async settled(): Promise<void> {
    while (this.chains.size > 0) {
      await Promise.all(this.chains.values())
    }
  }

  /** Whether any question waits on an edge; false skips every lookup. */
  watching(): boolean {
    return this.awaiting.size > 0 || this.linked.size > 0 || this.changing.size > 0
  }

  private changed(key: string): void {
    this.changing.forEach((keys) => keys.add(key))
  }

  private onEdge(edge: QuestionEdge): void {
    switch (edge.kind) {
      case 'take':
        this.childHolds.delete(edge.taker)
        this.request(edge.taker)
        return
      case 'dispatch': {
        this.changed(`dispatch:${edge.id}`)
        if (this.awaiting.size > 0) {
          takersLinkedTo(this.db, edge.id).forEach((taker) => this.request(taker))
        }
        this.onCreatorDispatch(edge.id)
        return
      }
      case 'mailbox':
        return this.mailboxChanged(edge.mailbox)
      case 'pane':
        return this.terminalChanged(this.deps.terminalParty(edge.ptyId), false)
      case 'reachable':
        if (this.awaiting.size > 0) {
          remoteAskTakers(this.db, edge.environmentId).forEach((taker) => this.request(taker))
        }
        return
      case 'mail':
        if (this.watched.size > 0 || this.changing.size > 0) {
          this.mailboxesOf(edge.ids).forEach((mailbox) => this.mailboxChanged(mailbox))
        }
        return
      case 'bot-request-settled': {
        const taker = `session:${edge.sessionId}`
        if (
          this.childHolds.onChildSettled(edge.sessionId, edge.sequence) &&
          (this.awaiting.has(taker) || this.chains.has(taker))
        ) {
          this.request(taker)
        }
      }
    }
  }

  private onCreatorDispatch(dispatchId: string): void {
    const creator =
      this.awaitingHandoff.size > 0 || this.changingHandoff.size > 0
        ? rootCreatorSessionOfDispatch(this.db, dispatchId)
        : null
    const taker = creator ? this.deps.sessionParty(creator) : null
    if (!taker) {
      return
    }
    this.changed(`creator-dispatch:${taker}`)
    if (this.awaitingHandoff.has(taker) && !this.childHolds.skipsStoppedObservation(taker)) {
      this.request(taker)
    }
  }

  private mailboxChanged(mailbox: string): void {
    this.changed(`mailbox:${mailbox}`)
    this.watched.get(mailbox)?.forEach((taker) => this.request(taker))
  }

  private partyChanged(party: string, running: boolean): void {
    this.changed(`${running ? 'running' : 'party'}:${party}`)
    if (running) {
      return
    }
    if (this.awaiting.has(party) && !this.childHolds.skipsStoppedObservation(party)) {
      this.request(party)
    }
    this.linked.get(party)?.forEach((taker) => this.request(taker))
  }

  private mailboxesOf(ids: readonly string[]): string[] {
    return this.db.db
      .prepare(
        `SELECT DISTINCT to_handle FROM messages WHERE id IN (${ids.map(() => '?').join(',')})`
      )
      .all(...ids)
      .flatMap(({ to_handle }) => (typeof to_handle === 'string' ? [to_handle] : []))
  }

  private forget(taker: string, clearCache = true): void {
    this.awaiting.delete(taker)
    this.awaitingHandoff.delete(taker)
    if (clearCache) {
      this.childHolds.clear(taker)
    }
    for (const map of [this.linked, this.watched]) {
      for (const [key, takers] of map) {
        takers.delete(taker)
        if (takers.size === 0) {
          map.delete(key)
        }
      }
    }
  }

  private async decide(taker: string): Promise<void> {
    const slice = this.childHolds.loadSlice(taker)
    if (!slice) {
      this.forget(taker)
      this.unverified.delete(taker)
      return
    }
    const { unheld, generation } = slice
    if (unheld.length === 0) {
      return this.record(taker, [], null, [], generation)
    }
    const questions = unheld.map((question) => question.messageId)
    const hasHandoff = unheld.some((entry) => entry.isHandoff)
    // Wording first, so nothing is awaited between dispatch/fact reads and the write.
    const write = await this.deps.notices(taker, questions)
    const changes = new Set<string>()
    this.changing.add(changes)
    if (hasHandoff) {
      this.changingHandoff.add(taker)
    }
    let read: Awaited<ReturnType<typeof readDecisionFacts>>
    try {
      read = await readDecisionFacts(this.db, this.deps.reads, taker, questions, hasHandoff)
    } finally {
      this.changing.delete(changes)
      this.changingHandoff.delete(taker)
    }
    const { sessionDispatches, dispatches, parties, facts } = read
    const changed = (prefix: 'party' | 'running') =>
      decisionReadChanged(changes, prefix, taker, parties, facts, dispatches, hasHandoff)
    if (changed('party')) {
      this.record(taker, parties, facts, unheld, generation)
      return this.request(taker)
    }
    const remaining = changed('running')
      ? unheld
      : this.tell(taker, facts, write, unheld, sessionDispatches)
    this.record(taker, parties, facts, remaining, generation)
  }

  /** Tells what is owed now; returns entries from `unheld` that are still awaiting. */
  private tell(
    taker: string,
    facts: QuestionPartyFacts,
    write: QuestionNoticeWriter,
    unheld: readonly AwaitingQuestionEntry[],
    sessionDispatches: readonly string[]
  ): AwaitingQuestionEntry[] {
    let unverified = false
    const onNotice: QuestionNoticeWriter = (n) => {
      const r = write(n)
      unverified ||= r === 'unverified'
      return r
    }
    const { remaining } = reconcileQuestionBatch(
      this.db,
      facts,
      onNotice,
      taker,
      unheld,
      sessionDispatches
    )
    if (unverified) {
      this.unverified.add(taker)
    } else if (this.unverified.delete(taker) && this.unverified.size === 0) {
      this.seenSinceUnverified.clear()
    }
    return remaining
  }

  /** Remembers what holds a taker's questions, so the edge that ends the hold decides again. */
  private record(
    taker: string,
    parties: readonly string[],
    facts: QuestionPartyFacts | null,
    remaining: readonly AwaitingQuestionEntry[],
    generation: number
  ): void {
    const live = this.childHolds.takeLive(taker, remaining, generation)
    const stillActive = live.nextPending.length > 0 || live.cache !== null
    this.forget(taker, !stillActive)
    if (!stillActive) {
      return
    }
    this.awaiting.add(taker)
    if (live.nextPending.some((entry) => entry.isHandoff)) {
      this.awaitingHandoff.add(taker)
    }
    this.childHolds.restore(taker, live.cache, live.nextPending, live.preservePending)
    if (live.nextPending.length === 0 || !facts) {
      return
    }
    for (const party of parties) {
      if (party !== taker) {
        this.add(this.linked, party, taker)
      }
      facts.mailboxes(party).forEach((mailbox) => this.add(this.watched, mailbox, taker))
    }
  }

  private add(map: Map<string, Set<string>>, key: string, taker: string): void {
    const takers = map.get(key) ?? new Set<string>()
    map.set(key, takers.add(taker))
  }
}
