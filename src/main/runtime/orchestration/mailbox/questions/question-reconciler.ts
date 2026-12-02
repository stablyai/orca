// Runs the agent-question decision on every edge that can change it: a take, mail leaving a
// mailbox a taker was waiting on, a delivery pass or typed pointer ending, a Dispatch or worker
// start changing, a chat's status observed or closed, a terminal agent's phase, and the database
// opening. No timers: each edge decides with fresh facts, one decision per taker at a time.
import type { OrchestrationDb } from '../../db/orchestration-db'
import { listenForQuestionEdges, type QuestionEdge } from '../../db/messages/question-edges'
import {
  activeSessionDispatches,
  awaitingTakers,
  linkedDispatches,
  reconcileQuestionBatch,
  remoteAskTakers,
  takersLinkedTo,
  type AwaitingQuestionEntry,
  type QuestionNoticeWriter,
  type QuestionPartyFacts
} from './question-reconcile'
import { QuestionChildHoldCache } from './question-child-hold-cache'
import {
  dispatchParty,
  readQuestionPartyFacts,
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
    if (this.awaiting.has(taker)) {
      this.request(taker)
    }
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
          const creator = this.db.getDispatchContextById(edge.id)?.creator_orca_session_id
          const taker = creator ? this.deps.sessionParty(creator) : null
          if (
            taker &&
            this.awaiting.has(taker) &&
            !this.childHolds.skipsStoppedObservation(taker)
          ) {
            this.request(taker)
          }
        }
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
        if (this.childHolds.onChildSettled(edge.sessionId, edge.sequence)) {
          this.changed(`party:${taker}`)
          if (this.awaiting.has(taker)) {
            this.request(taker)
          }
        }
      }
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

  private forget(taker: string): void {
    this.awaiting.delete(taker)
    this.childHolds.delete(taker)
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
    const { unheld } = slice
    if (unheld.length === 0) {
      this.record(taker, [], null, [])
      return
    }
    const questions = unheld.map((question) => question.messageId)
    const sessionDispatches = unheld.some((entry) => entry.isHandoff)
      ? activeSessionDispatches(this.db, taker)
      : []
    const dispatches = [
      ...new Set([
        ...questions.flatMap((id) => linkedDispatches(this.db, id)),
        ...sessionDispatches
      ])
    ]
    const workers = dispatches.flatMap((id) => dispatchParty(this.db, id) ?? [])
    const parties = [taker, ...workers]
    // Wording first, so nothing is awaited between the facts and the write.
    const write = await this.deps.notices(taker, questions)
    const changes = new Set<string>()
    this.changing.add(changes)
    let facts: QuestionPartyFacts
    try {
      facts = await readQuestionPartyFacts(this.db, this.deps.reads, parties)
    } finally {
      this.changing.delete(changes)
    }
    const changedWhileRead = (prefix: string) =>
      [
        ...parties.map((party) => `${prefix}:${party}`),
        ...(prefix === 'party'
          ? [
              ...parties.flatMap((party) => facts.mailboxes(party).map((m) => `mailbox:${m}`)),
              ...dispatches.map((id) => `dispatch:${id}`)
            ]
          : [])
      ].some((key) => changes.has(key))
    if (changedWhileRead('party')) {
      this.childHolds.delete(taker)
      this.record(taker, parties, facts, unheld)
      this.request(taker)
      return
    }
    const remaining = changedWhileRead('running')
      ? unheld
      : this.tell(taker, facts, write, unheld, sessionDispatches)
    this.record(taker, parties, facts, remaining)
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
    const { remaining } = reconcileQuestionBatch(
      this.db,
      facts,
      (notice) => {
        const result = write(notice)
        unverified ||= result === 'unverified'
        return result
      },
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
    remaining: readonly AwaitingQuestionEntry[]
  ): void {
    const { cache, nextPending } = this.childHolds.takeLive(taker, remaining)
    this.forget(taker)
    if (nextPending.length === 0 && !cache) {
      return
    }
    this.awaiting.add(taker)
    if (cache) {
      this.childHolds.restore(taker, cache, nextPending)
    }
    if (nextPending.length > 0 && facts) {
      for (const party of parties) {
        if (party !== taker) {
          this.add(this.linked, party, taker)
        }
        for (const mailbox of facts.mailboxes(party)) {
          this.add(this.watched, mailbox, taker)
        }
      }
    }
  }

  private add(map: Map<string, Set<string>>, key: string, taker: string): void {
    const takers = map.get(key) ?? new Set<string>()
    takers.add(taker)
    map.set(key, takers)
  }
}
