import { noteQuestionEdge } from '../../db/messages/question-edges'

/** One delivery pass per mailbox at a time: edges that arrive during a pass run one more after it,
 *  so none is lost. While a pass runs, what it sends isn't in the chat's journal yet. */
export class StructuredMailPasses {
  private readonly inFlight = new Set<string>()
  private readonly idle = new Map<string, PromiseWithResolvers<void>>()
  private readonly escalationTails = new Map<string, Promise<unknown>>()
  private readonly rerun = new Map<
    string,
    {
      reserved: Set<string>
      pass: (reservedTypes?: ReadonlySet<string>) => Promise<void>
      failed: () => void
      runningAgentOnly: boolean
    }
  >()

  has(mailboxHandle: string): boolean {
    return this.inFlight.has(mailboxHandle)
  }

  /** A failed escalation waits behind current work without polling its mailbox. */
  afterPass = async <T>(mailbox: string, run: () => Promise<T>): Promise<T> => {
    const previous = this.escalationTails.get(mailbox)
    const pending = (async () => {
      await previous?.catch(() => {})
      if (this.inFlight.has(mailbox)) {
        let idle = this.idle.get(mailbox)
        if (!idle) {
          idle = Promise.withResolvers<void>()
          this.idle.set(mailbox, idle)
        }
        await idle.promise
      }
      return run()
    })()
    this.escalationTails.set(mailbox, pending)
    try {
      return await pending
    } finally {
      if (this.escalationTails.get(mailbox) === pending) {
        this.escalationTails.delete(mailbox)
      }
    }
  }

  async run(
    mailboxHandle: string,
    reservedTypes: ReadonlySet<string> | undefined,
    pass: (reservedTypes?: ReadonlySet<string>) => Promise<void>,
    failed: () => void,
    runningAgentOnly = false
  ): Promise<void> {
    if (this.inFlight.has(mailboxHandle)) {
      const existing = this.rerun.get(mailboxHandle)
      const reserved = existing?.reserved ?? new Set<string>()
      reservedTypes?.forEach((type) => reserved.add(type))
      const keepExisting = existing !== undefined && !existing.runningAgentOnly && runningAgentOnly
      this.rerun.set(mailboxHandle, {
        reserved,
        pass: keepExisting ? existing.pass : pass,
        failed: keepExisting ? existing.failed : failed,
        runningAgentOnly: existing
          ? existing.runningAgentOnly && runningAgentOnly
          : runningAgentOnly
      })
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
        void this.run(mailboxHandle, again, rerun.pass, rerun.failed, rerun.runningAgentOnly).catch(
          () => undefined
        )
      } else if (this.idle.size > 0) {
        const idle = this.idle.get(mailboxHandle)
        this.idle.delete(mailboxHandle)
        idle?.resolve()
      }
    }
  }
}
