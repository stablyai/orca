import type { AcpStructuredSession } from './acp-structured-session-contract'
import * as childState from './children/acp-structured-child'
import type { AcpStructuredChild } from './children/acp-structured-child'

/** Tracks in-flight dispatch preparation so mail and boundary-drained follow-ups stay ordered. */
export class AcpSessionDispatchGates {
  private readonly preparingMail = new WeakMap<AcpStructuredSession, number>()
  private readonly preparingQueued = new WeakMap<AcpStructuredSession, number>()
  /** Sessions where a queue check actually observed preparation gating, needing a wake on release. */
  private readonly gated = new WeakSet<AcpStructuredSession>()

  async track<T>(session: AcpStructuredSession, mail: boolean, run: () => Promise<T>): Promise<T> {
    const map = mail ? this.preparingMail : this.preparingQueued
    map.set(session, (map.get(session) ?? 0) + 1)
    try {
      return await run()
    } finally {
      const remaining = (map.get(session) ?? 1) - 1
      map.set(session, remaining)
      if (
        remaining === 0 &&
        !this.isPreparing(session) &&
        this.gated.delete(session) &&
        !session.ended &&
        session.journalClosed === null
      ) {
        session.events?.publish({ queueOnly: true })
      }
    }
  }

  preparing(session: AcpStructuredSession): boolean {
    if (!this.isPreparing(session)) {
      return false
    }
    this.gated.add(session)
    return true
  }

  queueBoundaryState(session: AcpStructuredChild | undefined): 'drain' | 'hold' | undefined {
    if (!childState.isAcpReadySession(session)) {
      return undefined
    }
    const state = session.turns.queueBoundaryState
    if (state === 'drain' && this.preparing(session)) {
      return 'hold'
    }
    return state
  }

  private isPreparing(session: AcpStructuredSession): boolean {
    return Boolean(this.preparingMail.get(session) || this.preparingQueued.get(session))
  }
}
