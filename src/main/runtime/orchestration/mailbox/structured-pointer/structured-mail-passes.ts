import { noteQuestionEdge } from '../../db/messages/question-edges'
import type { OrchestrationDb } from '../../db/orchestration-db'

export type MailArrivals = {
  db: OrchestrationDb
  sessionId: string
  ids: Set<string>
  reservedTypes?: ReadonlySet<string>
}

/** One delivery pass per mailbox at a time: edges that arrive during a pass run one more after it,
 *  so none is lost. While a pass runs, what it sends isn't in the chat's journal yet. */
export class StructuredMailPasses {
  private readonly inFlight = new Set<string>()
  private readonly arrivals = new Map<string, MailArrivals>()
  private readonly idle = new Map<string, PromiseWithResolvers<void>>()
  private readonly tails = new Map<string, Promise<unknown>>()
  private readonly rerun = new Map<
    string,
    {
      reserved: Set<string>
      pass: (reservedTypes?: ReadonlySet<string>) => Promise<void>
      failed: () => void
    }
  >()

  has(mailboxHandle: string): boolean {
    return this.inFlight.has(mailboxHandle)
  }

  noteArrivals(mailbox: string, next: MailArrivals): void {
    if (!this.inFlight.has(mailbox)) {
      return
    }
    const current = this.arrivals.get(mailbox)
    if (current?.db === next.db && current.sessionId === next.sessionId) {
      next.ids.forEach((id) => current.ids.add(id))
    } else {
      this.arrivals.set(mailbox, next)
    }
  }

  arrivalsFor(mailbox: string): MailArrivals | undefined {
    return this.arrivals.get(mailbox)
  }

  hasArrival = (mailbox: string): boolean => this.arrivals.has(mailbox)

  /** Waits until the current pass and any queued reruns for this mailbox finish. */
  whenIdle(mailbox: string): Promise<void> {
    if (!this.inFlight.has(mailbox)) {
      return Promise.resolve()
    }
    let idle = this.idle.get(mailbox)
    if (!idle) {
      idle = Promise.withResolvers<void>()
      this.idle.set(mailbox, idle)
    }
    return idle.promise
  }

  /** Escalations and startup recovery wait behind current work without polling the mailbox. */
  afterPass = async <T>(mailbox: string, run: () => Promise<T>): Promise<T> => {
    const previous = this.tails.get(mailbox)
    const pending = (async () => {
      await previous?.catch(() => {})
      while (this.inFlight.has(mailbox)) {
        await this.whenIdle(mailbox)
      }
      return run()
    })()
    this.tails.set(mailbox, pending)
    try {
      return await pending
    } finally {
      if (this.tails.get(mailbox) === pending) {
        this.tails.delete(mailbox)
      }
    }
  }

  async run(
    mailboxHandle: string,
    reservedTypes: ReadonlySet<string> | undefined,
    pass: (reservedTypes?: ReadonlySet<string>) => Promise<void>,
    failed: () => void
  ): Promise<void> {
    if (this.inFlight.has(mailboxHandle)) {
      const reserved = this.rerun.get(mailboxHandle)?.reserved ?? new Set<string>()
      reservedTypes?.forEach((type) => reserved.add(type))
      this.rerun.set(mailboxHandle, { reserved, pass, failed })
      return
    }
    this.inFlight.add(mailboxHandle)
    try {
      await pass(reservedTypes)
    } catch (error) {
      failed()
      throw error
    } finally {
      this.inFlight.delete(mailboxHandle)
      // However the pass ended, a question its handover held is decided again.
      noteQuestionEdge({ kind: 'mailbox', mailbox: mailboxHandle })
      const rerun = this.rerun.get(mailboxHandle)
      if (rerun) {
        this.rerun.delete(mailboxHandle)
        const again = rerun.reserved.size > 0 ? rerun.reserved : undefined
        void this.run(mailboxHandle, again, rerun.pass, rerun.failed).catch(() => undefined)
      } else {
        this.arrivals.delete(mailboxHandle)
        const idle = this.idle.get(mailboxHandle)
        if (idle) {
          this.idle.delete(mailboxHandle)
          idle.resolve()
        }
      }
    }
  }
}
