/** Mailboxes waiting for their chat's next journal edge, indexed by that chat, and the journal watch each
 *  such chat keeps only while it has one. */

export type ParkedMailbox = {
  sessionId: string
  reservedTypes: ReadonlySet<string> | undefined
}

export class StructuredMailboxParking {
  /** Retain the parked session ids: transient resolution failure must not erase unrelated workers' retry edges. */
  private readonly parked = new Map<string, Map<string, ParkedMailbox>>()
  private readonly sessionsOf = new Map<string, Set<string>>()
  /** Sessions with parked mail hear their own journal, coordinators included, not only status edges. */
  private readonly watches = new Map<string, () => void>()
  /** Delegated session that triggered a localized journal edge; null forces a full settle. */
  private readonly changedSession = new Map<string, string | null>()

  constructor(
    private readonly deps: {
      /** Coalesced journal publications of a session; returns the unsubscribe. */
      watchJournal: (sessionId: string, onActivity: () => void) => () => void
      onActivity: (sessionId: string) => void
    }
  ) {}

  park(mailboxHandle: string, sessionId: string, reservedTypes?: ReadonlySet<string>): void {
    this.reconcile(mailboxHandle, [sessionId], reservedTypes)
  }

  /** Reconcile watches for `targetSessionId` plus any delegated sessions holding cards from this mailbox. */
  parkMailbox(
    db: { getStructuredMailSends: (handle: string) => readonly { session_id: string }[] },
    mailboxHandle: string,
    targetSessionId: string,
    reservedTypes?: ReadonlySet<string>
  ): void {
    const sessions = new Set<string>([targetSessionId])
    for (const row of db.getStructuredMailSends(mailboxHandle)) {
      sessions.add(row.session_id)
    }
    this.reconcile(mailboxHandle, sessions, reservedTypes)
  }

  /** Reconcile the exact set of sessions watched for `mailboxHandle` without recreating unchanged watches. */
  reconcile(
    mailboxHandle: string,
    sessionIds: Iterable<string>,
    reservedTypes?: ReadonlySet<string>
  ): void {
    const desired = new Set(sessionIds)
    const existing = this.sessionsOf.get(mailboxHandle)
    if (existing) {
      for (const prev of existing) {
        if (!desired.has(prev)) {
          existing.delete(prev)
          const own = this.parked.get(prev)
          own?.delete(mailboxHandle)
          if (!own?.size) {
            this.forget(prev)
          }
        }
      }
      if (existing.size === 0) {
        this.sessionsOf.delete(mailboxHandle)
      }
    }
    for (const sessionId of desired) {
      this.parkAdditional(mailboxHandle, sessionId, reservedTypes)
    }
  }

  /** Watch an additional session (such as a routed item-turn session) for this mailbox without
   *  dropping watches on other sessions still holding cards from the same mailbox. */
  parkAdditional(
    mailboxHandle: string,
    sessionId: string,
    reservedTypes?: ReadonlySet<string>
  ): void {
    const own = this.parked.get(sessionId) ?? new Map<string, ParkedMailbox>()
    own.set(mailboxHandle, { sessionId, reservedTypes })
    this.parked.set(sessionId, own)
    let sessions = this.sessionsOf.get(mailboxHandle)
    if (!sessions) {
      sessions = new Set()
      this.sessionsOf.set(mailboxHandle, sessions)
    }
    sessions.add(sessionId)
    if (!this.watches.has(sessionId)) {
      this.watches.set(
        sessionId,
        this.deps.watchJournal(sessionId, () => this.onWatched(sessionId))
      )
    }
  }

  /** A session's watch ends with its last parked mailbox, retargeted ones included. */
  unpark(mailboxHandle: string): void {
    const sessions = this.sessionsOf.get(mailboxHandle)
    if (!sessions) {
      return
    }
    this.sessionsOf.delete(mailboxHandle)
    for (const sessionId of sessions) {
      const own = this.parked.get(sessionId)
      own?.delete(mailboxHandle)
      if (!own?.size) {
        this.forget(sessionId)
      }
    }
  }

  parkedFor(sessionId: string): [string, ParkedMailbox][] {
    return Array.from(this.parked.get(sessionId) ?? [])
  }

  noteActivity(mailboxHandle: string, sessionId: string, owner: string | undefined): void {
    const prev = this.changedSession.get(mailboxHandle)
    this.changedSession.set(
      mailboxHandle,
      owner && sessionId !== owner && (prev === undefined || prev === sessionId) ? sessionId : null
    )
  }

  clearNarrowed(mailboxHandle: string): void {
    this.changedSession.set(mailboxHandle, null)
  }

  takeNarrowed(mailboxHandle: string, owner: string | null): string | undefined {
    const narrowed = this.changedSession.get(mailboxHandle) ?? undefined
    this.changedSession.delete(mailboxHandle)
    return narrowed && narrowed !== owner ? narrowed : undefined
  }

  forget(sessionId: string): void {
    for (const mailboxHandle of this.parked.get(sessionId)?.keys() ?? []) {
      const sessions = this.sessionsOf.get(mailboxHandle)
      sessions?.delete(sessionId)
      if (sessions && sessions.size === 0) {
        this.sessionsOf.delete(mailboxHandle)
      }
    }
    this.parked.delete(sessionId)
    this.watches.get(sessionId)?.()
    this.watches.delete(sessionId)
  }

  /** A queue freeing room or a card changing is a journal edge, not a status edge. */
  private onWatched(sessionId: string): void {
    try {
      this.deps.onActivity(sessionId)
    } catch {
      // A database closing under shutdown: the mail stays for the next start's scan.
    }
  }
}
