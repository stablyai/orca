import {
  committedHandBackTypes,
  type MailHandBack
} from '../../db/messages/helper-mailbox-hand-back'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { RunCoordinatorBindRedrive } from './run-coordinator-bind-redrive'

export type HelperMailHandBackHost = {
  /** The database in use; a listener left on a replaced one does nothing. */
  getDb(): OrchestrationDb | null
  publishSleepingMail(scope: { mailboxes: Iterable<string> }): void
  owesAnySleepingMail(): boolean
  readonly coordinatorBindRedrive: Pick<RunCoordinatorBindRedrive, 'schedule'>
  scheduleRepoint(mailbox: string): void
  notifyMessageArrived(mailbox: string, type: string): void
}

/** Turns what a database commits about mailboxes (a read, a hand-back, a new coordinator) into wakes. */
export class HelperMailHandBack {
  constructor(private readonly host: HelperMailHandBackHost) {}

  bind(db: OrchestrationDb): void {
    db.mailReadListener = (mailboxes) =>
      queueMicrotask(() => {
        if (this.host.getDb() === db) {
          this.host.publishSleepingMail({ mailboxes })
        }
      })
    // Nobody asleep: a read can release no sleeping-mail hold, so it costs nothing extra.
    db.mailReadWanted = () => this.host.owesAnySleepingMail()
    db.mailHandBackListener = (handBack) => this.offer(db, handBack)
    db.runCoordinatorBoundListener = (runId) => {
      if (this.host.getDb() !== db) {
        return
      }
      this.host.coordinatorBindRedrive.schedule(db, runId)
    }
  }

  /** Wakes the Run for helper mail its creator's settlement moved there, once that committed. */
  private offer(db: OrchestrationDb, handBack: MailHandBack): void {
    // A replaced database's consumers belong to another runtime.
    if (this.host.getDb() !== db) {
      return
    }
    try {
      if (db.db.isTransaction) {
        this.host.scheduleRepoint(handBack.mailbox)
        return
      }
      // Re-read committed rows so rolled-back settlements wake nobody.
      for (const type of committedHandBackTypes(db, handBack)) {
        this.host.notifyMessageArrived(handBack.mailbox, type)
      }
    } catch (error) {
      console.warn('[orchestration] failed to offer handed-back helper mail', error)
      this.host.scheduleRepoint(handBack.mailbox)
    }
  }
}
