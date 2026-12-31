import { exposeUtcTimestamp } from '../db/utc-timestamp'
import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import type { readCrewApprovals, readCrewQuestions, readCrewTraffic } from './crew-query'
import { keepWithinCapacity } from './crew-source-capacity'

type Traffic = ReturnType<typeof readCrewTraffic>
type Questions = ReturnType<typeof readCrewQuestions>
type Approvals = ReturnType<typeof readCrewApprovals>
type MailReads = {
  traffic: (aliases: string[], since: number) => Traffic
  questions: (aliases: string[]) => Questions
  approvals: (aliases: string[]) => Approvals
}

type Mailbox = {
  aliases: readonly string[]
  traffic?: {
    rows: Traffic
    queriedAt: number
    validThrough: number
  }
  questions?: Questions
  approvals?: Approvals
}

/** What each set of aliases sent and received, with its open questions and approvals. */
export class CrewSourceMail {
  private readonly mailboxes = new Map<string, Mailbox>()

  constructor(
    private readonly read: MailReads,
    private readonly capacity: () => number
  ) {}

  traffic(aliases: string[], now: number): Traffic {
    const input = this.mailbox(aliases)
    const cached = input.traffic
    if (cached && now >= cached.queriedAt && now <= cached.validThrough) {
      return cached.rows
    }
    const rows = this.read.traffic(aliases, now - AGENT_STATUS_STALE_AFTER_MS)
    let validThrough = Infinity
    for (const row of rows) {
      const at = Date.parse(exposeUtcTimestamp(row.created_at)!)
      validThrough = Math.min(
        validThrough,
        Number.isFinite(at) ? at + AGENT_STATUS_STALE_AFTER_MS : -Infinity
      )
    }
    input.traffic = { rows, queriedAt: now, validThrough }
    return rows
  }

  questions(aliases: string[]): Questions {
    const input = this.mailbox(aliases)
    return (input.questions ??= this.read.questions(aliases))
  }

  approvals(aliases: string[]): Approvals {
    const input = this.mailbox(aliases)
    return (input.approvals ??= this.read.approvals(aliases))
  }

  /** Forgets every mailbox, or those that hold one of the addresses. */
  invalidateTraffic(addresses?: ReadonlySet<string>): void {
    for (const [key, input] of this.mailboxes) {
      if (!addresses || input.aliases.some((address) => addresses.has(address))) {
        this.mailboxes.delete(key)
      }
    }
  }

  private mailbox(aliases: string[]): Mailbox {
    const selected = [...new Set(aliases)].sort()
    const key = JSON.stringify(selected)
    return (
      this.mailboxes.get(key) ??
      keepWithinCapacity(this.mailboxes, key, { aliases: selected }, this.capacity)
    )
  }
}
