// Runs the agent-question decision on every edge that can change it: a take, mail leaving a
// mailbox a taker was waiting on, a delivery pass or typed pointer ending, a Dispatch or worker
// start changing, a passed-on request settling or waiting on its owner, a chat's status observed or
// closed, a terminal agent's phase, and the database opening. No timers: each edge decides with
// fresh facts, one decision per taker at a time.
import type { OrchestrationDb } from '../../db/orchestration-db'
import { listenForQuestionEdges, type QuestionEdge } from '../../db/messages/question-edges'
import {
  awaitingQuestions,
  awaitingTakers,
  linkedDispatches,
  parentQuestionTakers,
  passedOnParties,
  reconcileQuestions,
  remoteAskTakers,
  takersLinkedTo,
  type QuestionNoticeWriter,
  type QuestionPartyFacts
} from './question-reconcile'
import {
  dispatchParty,
  readQuestionPartyFacts,
  type QuestionPartyReads
} from './question-party-facts'
import { QuestionTakerHolds } from './question-taker-holds'

export type QuestionReconcilerDeps = {
  reads: QuestionPartyReads
  /** The notice writer for these questions, with any wording facts read first. */
  notices(taker: string, messageIds: readonly string[]): Promise<QuestionNoticeWriter>
  /** The taker key of a chat or terminal agent, from a live session id or a pty. */
  sessionParty(sessionId: string): string
  terminalParty(ptyId: string): string | null
  /** Shared replacement hold tracker so holds taken before DB open survive into start(). */
  holds?: QuestionTakerHolds
}

type TerminalTaker = { ptyId: string; paneKeys: readonly string[]; awaitingTurn: Set<string> }

export class QuestionReconciler {
  /** Takers holding a question whose asker may be owed a notice. */
  private readonly awaiting = new Set<string>()
  /** Terminal takers' pty and panes, kept past a disconnect, and asks held for their next turn. */
  private readonly terminalTakers = new Map<string, TerminalTaker>()
  /** Asks only a terminal's latest submit holds, so a refused Enter drops no earlier turn's hold. */
  private readonly submitHeld = new Map<string, readonly string[]>()
  /** Linked workers (and their helpers), to the takers whose questions they were started for. */
  private readonly linked = new Map<string, Set<string>>()
  /** Linked workers' ptys to their parties: a disconnected pty no longer names its terminal. */
  private readonly linkedPtys = new Map<string, string>()
  /** Mailboxes whose mail held a taker at its last decision. */
  private readonly watched = new Map<string, Set<string>>()
  private readonly queued = new Set<string>()
  /** Takers holding a question whose asker couldn't be verified yet, and the chats seen since. */
  private readonly unverified = new Set<string>()
  private readonly seenSinceUnverified = new Set<string>()
  /** What changed while each running decision read its facts (`party:`, `mailbox:`, `dispatch:`). */
  private readonly changing = new Set<Set<string>>()
  private readonly holds: QuestionTakerHolds
  private readonly chains = new Map<string, Promise<void>>()

  constructor(
    private readonly db: OrchestrationDb,
    private readonly deps: QuestionReconcilerDeps
  ) {
    this.holds = deps.holds ?? new QuestionTakerHolds()
    this.holds.attach(this.awaiting, (taker) => this.request(taker))
  }

  /** Listens for the database's edges; `decide` picks the takers held from before to decide now. */
  start(decide: (taker: string) => boolean = () => true): () => void {
    const stop = listenForQuestionEdges((edge) => this.onEdge(edge))
    this.decideAll(decide)
    return () => {
      stop()
      this.holds.detach(this.awaiting)
    }
  }

  /** Every taker still awaiting: at open, when a chat host installs, and on pause or delete. */
  decideAll(decide: (taker: string) => boolean = () => true): void {
    for (const taker of awaitingTakers(this.db)) {
      if (decide(taker)) {
        this.request(taker)
      }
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
      if (working) {
        this.terminalTakers.get(party)?.awaitingTurn.clear()
      }
      this.partyChanged(party, working)
    }
  }

  /** A pane's phase changed: re-decides the terminal takers it showed other than `party`. */
  paneChanged(paneKey: string, party: string | null): void {
    this.revisitTerminalTakers(
      (taker, terminal) => taker !== party && terminal.paneKeys.includes(paneKey)
    )
  }

  /** A PTY can disconnect without another agent phase. Re-read its original taker's facts. */
  ptyChanged(ptyId: string | null): void {
    this.revisitTerminalTakers((_, terminal) => ptyId === null || terminal.ptyId === ptyId)
    const worker = ptyId === null ? undefined : this.linkedPtys.get(ptyId)
    for (const party of ptyId === null ? this.linkedPtys.values() : worker ? [worker] : []) {
      this.partyChanged(party, false)
    }
  }

  /** Decides this taker's questions, after any decision already running for it. */
  request(taker: string): void {
    if (this.holds.defer(taker) || this.queued.has(taker)) {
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
    const { awaiting, terminalTakers, linked, changing, holds } = this
    return awaiting.size + terminalTakers.size + linked.size + changing.size + holds.size > 0
  }

  private changed(key: string): void {
    this.changing.forEach((keys) => keys.add(key))
  }

  private revisitTerminalTakers(match: (taker: string, terminal: TerminalTaker) => boolean): void {
    for (const [taker, terminal] of this.terminalTakers) {
      if (match(taker, terminal)) {
        this.partyChanged(taker, false)
      }
    }
  }

  /** Tracks a terminal taker; questions its idle terminal took in a turn wait for that turn. */
  private noteTerminalTake(taker: string, ids: readonly string[], inTurn: boolean): void {
    this.changed(`party:${taker}`)
    const terminal = this.deps.reads.terminal(taker.slice('terminal:'.length))
    if (!terminal?.takesInput && !terminal?.awaitsPerson) {
      return
    }
    const { ptyId, paneKeys, working, awaitsPerson } = terminal
    if (working || awaitsPerson) {
      this.terminalTakers.set(taker, { ptyId, paneKeys, awaitingTurn: new Set() })
      return
    }
    const prior = this.terminalTakers.get(taker)
    const awaitingTurn = prior?.ptyId === ptyId ? prior.awaitingTurn : new Set<string>()
    if (inTurn) {
      // The read or submit that wakes this terminal can precede its working hook.
      ids.forEach((id) => awaitingTurn.add(id))
    }
    this.terminalTakers.set(taker, { ptyId, paneKeys, awaitingTurn })
  }

  /** Holds what a terminal took before for the turn mail starts there, until its working hook. */
  private noteTerminalSubmit(taker: string, startsTurn: boolean): void {
    const earlier = this.terminalTakers.get(taker)?.awaitingTurn
    if (!startsTurn) {
      this.submitHeld.get(taker)?.forEach((id) => earlier?.delete(id))
    }
    this.submitHeld.delete(taker)
    if (startsTurn && (this.awaiting.has(taker) || this.chains.has(taker))) {
      const held = this.heldBy(taker).filter((id) => !earlier?.has(id))
      if (held.length > 0) {
        this.submitHeld.set(taker, held)
        this.noteTerminalTake(taker, held, true)
      }
    }
  }

  private onEdge(edge: QuestionEdge): void {
    switch (edge.kind) {
      case 'take':
        if (edge.taker.startsWith('terminal:')) {
          this.noteTerminalTake(edge.taker, edge.ids, edge.inTurn)
        }
        this.request(edge.taker)
        return
      case 'submit':
        // The pointer's `pane` edge decides once it settles.
        return this.noteTerminalSubmit(edge.taker, edge.startsTurn)
      case 'coordinator':
        this.terminalTakers.get(edge.taker)?.awaitingTurn.delete(edge.messageId)
        this.request(edge.taker)
        return
      case 'dispatch':
        this.changed(`dispatch:${edge.id}`)
        return this.requestAwaiting(() => takersLinkedTo(this.db, edge.id, edge.leftQuestion))
      case 'rebound':
        return this.workerRebound(`terminal:${edge.from}`, `terminal:${edge.to}`)
      case 'settled':
        return this.requestAwaiting(() => parentQuestionTakers(this.db, edge.id))
      case 'mailbox':
        return this.mailboxChanged(edge.mailbox)
      case 'pane': {
        const party = this.deps.terminalParty(edge.ptyId)
        return party ? this.terminalChanged(party, false) : this.ptyChanged(edge.ptyId)
      }
      case 'reachable':
        return this.requestAwaiting(() => remoteAskTakers(this.db, edge.environmentId))
      case 'mail':
        if (this.watched.size > 0 || this.changing.size > 0) {
          this.mailboxesOf(edge.ids).forEach((mailbox) => this.mailboxChanged(mailbox))
        }
    }
  }

  /** Looks up takers to decide again only while any question waits. */
  private requestAwaiting(takers: () => string[]): void {
    if (this.awaiting.size > 0) {
      takers().forEach((taker) => this.request(taker))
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
    if (this.awaiting.has(party)) {
      this.request(party)
    }
    this.linked.get(party)?.forEach((taker) => this.request(taker))
  }

  /** Follows a worker, and the questions it holds, to its new terminal; that terminal's own rest
   *  decides those it was linked to. */
  private workerRebound(from: string, to: string): void {
    this.changed(`party:${from}`)
    this.request(from)
    this.request(to)
    const takers = this.linked.get(from)
    if (takers) {
      this.linked.delete(from)
      this.dropUnlinkedPtys()
      takers.forEach((taker) => this.link(taker, [to]))
    }
  }

  private link(taker: string, parties: readonly string[]): void {
    for (const party of parties) {
      if (party === taker) {
        continue
      }
      this.add(this.linked, party, taker)
      const ptyId = party.startsWith('terminal:')
        ? this.deps.reads.terminal(party.slice('terminal:'.length))?.ptyId
        : undefined
      if (ptyId) {
        this.linkedPtys.set(ptyId, party)
      }
    }
  }

  private dropUnlinkedPtys(): void {
    for (const [ptyId, party] of this.linkedPtys) {
      if (!this.linked.has(party)) {
        this.linkedPtys.delete(ptyId)
      }
    }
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
    for (const map of [this.linked, this.watched]) {
      for (const [key, takers] of map) {
        takers.delete(taker)
        if (takers.size === 0) {
          map.delete(key)
        }
      }
    }
    this.dropUnlinkedPtys()
  }

  private async decide(taker: string): Promise<void> {
    if (this.holds.defer(taker)) {
      return
    }
    const awaiting = awaitingQuestions(this.db, taker)
    const questions = awaiting.map((question) => question.messageId)
    if (questions.length === 0) {
      this.terminalTakers.delete(taker)
      this.submitHeld.delete(taker)
      this.forget(taker)
      this.unverified.delete(taker)
      return
    }
    const dispatches = questions.flatMap((id) => linkedDispatches(this.db, id))
    const workers = dispatches.flatMap((id) => dispatchParty(this.db, id) ?? [])
    const passedOn = awaiting.flatMap(({ messageId, kind }) =>
      kind === 'bot' ? passedOnParties(this.db, messageId) : []
    )
    const parties = [taker, ...workers, ...passedOn]
    // Before the reads: a worker whose terminal goes during them is still found by its pty.
    this.link(taker, parties)
    // Wording first, so nothing is awaited between the facts and the write. A change during either
    // read counts, since the wording reads the taker's chat too.
    const changes = new Set<string>()
    this.changing.add(changes)
    let write: QuestionNoticeWriter
    let facts: QuestionPartyFacts
    try {
      write = await this.deps.notices(taker, questions)
      facts = await readQuestionPartyFacts(this.db, this.deps.reads, parties)
    } finally {
      this.changing.delete(changes)
    }
    if (this.holds.defer(taker)) {
      this.record(taker, parties, facts, questions)
      return
    }
    // A party, mailbox or Dispatch it read changed while it read: tell nothing on those facts. A
    // party that started running holds the questions until its stop; anything else decides again.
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
      this.request(taker)
    } else if (!changedWhileRead('running')) {
      // A delivery pass hands a terminal no mail once it is gone or stops taking input.
      const turnCanStart = facts.mailboxes(taker).length > 0
      if (facts.running(taker) || !turnCanStart) {
        this.terminalTakers.get(taker)?.awaitingTurn.clear()
      }
      this.record(taker, parties, facts, this.tell(taker, facts, write))
      return
    }
    this.record(taker, parties, facts, questions)
  }

  /** Tells what is owed now; the ids still held. */
  private tell(taker: string, facts: QuestionPartyFacts, write: QuestionNoticeWriter): string[] {
    let unverified = false
    reconcileQuestions(
      this.db,
      facts,
      (notice) => {
        if (this.terminalTakers.get(taker)?.awaitingTurn.has(notice.messageId)) {
          return 'held'
        }
        const result = write(notice)
        unverified ||= result === 'unverified'
        return result
      },
      taker
    )
    if (unverified) {
      this.unverified.add(taker)
    } else if (this.unverified.delete(taker) && this.unverified.size === 0) {
      this.seenSinceUnverified.clear()
    }
    return this.heldBy(taker)
  }

  private heldBy(taker: string): string[] {
    return awaitingQuestions(this.db, taker).map((question) => question.messageId)
  }

  /** Remembers what holds a taker's questions, so the edge that ends the hold decides again. */
  private record(
    taker: string,
    parties: readonly string[],
    facts: QuestionPartyFacts,
    held: readonly string[]
  ): void {
    this.forget(taker)
    if (held.length === 0) {
      this.terminalTakers.delete(taker)
      return
    }
    this.awaiting.add(taker)
    this.link(taker, parties)
    for (const party of parties) {
      for (const mailbox of facts.mailboxes(party)) {
        this.add(this.watched, mailbox, taker)
      }
    }
  }

  private add(map: Map<string, Set<string>>, key: string, taker: string): void {
    const takers = map.get(key) ?? new Set<string>()
    takers.add(taker)
    map.set(key, takers)
  }
}
