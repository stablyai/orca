export type SleepingMailScope = { mailboxes?: Iterable<string>; panes?: Iterable<string> }
export type SleepingMailPass = { full: boolean; mailboxes: string[]; panes: string[] }

/** Coalesces what changed into one pass: named mailboxes and panes, or every sleeping pane. */
export class SleepingMailPassScheduler {
  private queued = false
  private lastFullPass = 0
  private readonly pending = {
    full: true,
    urgent: true,
    mailboxes: new Set<string>(),
    panes: new Set<string>()
  }

  constructor(
    private readonly runPass: (pass: SleepingMailPass) => void,
    /** Runs after every pass, however it ended. */
    private readonly afterPass: () => void
  ) {}

  request(scope?: SleepingMailScope, urgent = false): void {
    const pending = this.pending
    if (!scope) {
      pending.full = true
    }
    pending.urgent ||= urgent
    for (const mailbox of scope?.mailboxes ?? []) {
      pending.mailboxes.add(mailbox)
    }
    for (const pane of scope?.panes ?? []) {
      pending.panes.add(pane)
    }
    if (this.queued) {
      return
    }
    this.queued = true
    // A full pass re-queries every sleeper, so unnamed changes share one pass per second.
    const wait = pending.full && !pending.urgent ? this.lastFullPass + 1_000 - Date.now() : 0
    const run = () => {
      const full = pending.full
      pending.urgent = false
      this.lastFullPass = full ? Date.now() : this.lastFullPass
      const pass = { full, mailboxes: [...pending.mailboxes], panes: [...pending.panes] }
      pending.full = false
      pending.mailboxes.clear()
      pending.panes.clear()
      try {
        this.runPass(pass)
      } finally {
        this.afterPass()
        this.queued = false
        if (pending.full || pending.mailboxes.size || pending.panes.size) {
          this.request({})
        }
      }
    }
    if (wait > 0) {
      setTimeout(run, wait)
    } else {
      // A burst of availability edges (many hosts reconnecting) shares one full pass.
      ;(pending.full ? setImmediate : queueMicrotask)(run)
    }
  }
}
