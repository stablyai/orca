import type {
  AgentPaneChange,
  AgentTurnEndRow
} from '../../../../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { agentTurnHitOutage } from '#shared/agent-status/lifecycle/agent-turn-outage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { isMessagePointer } from '../formatting/message-formatting'
import type { OrchestrationMailboxTerminal } from '../routing/mailbox-owner'

const FIRST_PAUSE_MS = 60_000
const LONGEST_PAUSE_MS = 60 * FIRST_PAUSE_MS
/** The longest pause, and room for the CLI's own retries: a failure later than this is a new outage. */
const SAME_OUTAGE_MS = 2 * LONGEST_PAUSE_MS
/** About half a day without a model; after that a person has to start the agent again. */
const MAX_REPOINTS = 17
/** Unread mail announced earlier than this before the outage is mail the agent chose to leave. */
const ANNOUNCED_BEFORE_MS = 30 * 60_000

type Outage = {
  since: number
  /** The newest failed turn, and how many there were in a row. */
  failedAt: number
  turns: number
  /** The last failure the person was told of; absent once a turn reached its model, so the next is news. */
  told?: { at: number; error: string }
  timer?: ReturnType<typeof setTimeout>
}

/** A terminal agent is pointed at a message once. A turn that could not reach its model read nothing,
 *  so its unread mail is pointed at again, after a pause that doubles with each such turn in a row. */
export class OutageMailRepoint {
  private readonly outages = new Map<string, Outage>()

  constructor(
    private readonly deps: {
      getDb: () => OrchestrationDb | null
      getTerminal: (paneKey: string) => OrchestrationMailboxTerminal | null
      deliver: (ptyId: string) => void
    }
  ) {}

  /** `row` is the pane's newest report, null once its agent left. */
  observe({ kind, paneKey }: AgentPaneChange, row: AgentStatusIpcPayload | null | undefined): void {
    if (kind !== 'observed') {
      return
    }
    const lead = row?.mainAgent
    const last = this.outages.get(paneKey)
    if (!row || !lead?.failure || !agentTurnHitOutage(lead.failure)) {
      clearTimeout(last?.timer)
      if (last && row?.toolName) {
        last.told = undefined
      }
      // Until a turn under way ends, the outage may not be over.
      if (!lead || lead.state === 'done') {
        this.outages.delete(paneKey)
      }
      return
    }
    const failedAt = lead.stateStartedAt
    const outage = this.outageAt(paneKey, failedAt)
    // A restart brings back old failures too: work given up days ago is not for Orca to start again.
    if (outage?.failedAt === failedAt || (!outage && Date.now() - failedAt > LONGEST_PAUSE_MS)) {
      return
    }
    clearTimeout(last?.timer)
    this.pause(paneKey, {
      since: outage?.since ?? failedAt,
      failedAt,
      turns: (outage?.turns ?? 0) + 1,
      told: this.toldAlready(row) ?? { at: failedAt, error: lead.failure.error }
    })
  }

  /** One outage is news once: a turn Orca's own notice began, failing as the last one did, alerts
   *  nobody and is read once that failure is. */
  withToldFailure<T extends AgentTurnEndRow>(row: T): T {
    const told = this.toldAlready(row)
    return told ? { ...row, attentionTurnAt: told.at } : row
  }

  /** The pane's outage, if a turn that failed then still belongs to it. */
  private outageAt(paneKey: string, failedAt: number): Outage | undefined {
    const outage = this.outages.get(paneKey)
    return outage && failedAt - outage.failedAt <= SAME_OUTAGE_MS ? outage : undefined
  }

  private toldAlready(row: AgentTurnEndRow): Outage['told'] | undefined {
    const lead = row.mainAgent
    const told = lead && this.outageAt(row.paneKey, lead.stateStartedAt)?.told
    return told &&
      lead.failure?.error === told.error &&
      agentTurnHitOutage(lead.failure) &&
      lead.stateStartedAt !== told.at &&
      isMessagePointer(row.prompt)
      ? told
      : undefined
  }

  private pause(paneKey: string, outage: Outage): void {
    this.outages.set(paneKey, outage)
    if (outage.turns <= MAX_REPOINTS) {
      const pause = Math.min(LONGEST_PAUSE_MS, FIRST_PAUSE_MS * 2 ** (outage.turns - 1))
      outage.timer = setTimeout(() => this.repoint(paneKey, outage.since), pause)
      outage.timer.unref?.()
    }
  }

  private repoint(paneKey: string, since: number): void {
    try {
      const db = this.deps.getDb()
      const terminal = this.deps.getTerminal(paneKey)
      if (!db || !terminal) {
        return
      }
      // A worker's Dispatch mail is left to its coordinator, who hears of the failed turn.
      const runs = terminal.paneKeys.flatMap((key) => db.runs.runsBoundToPane(key))
      const unread = [terminal.handle, ...runs.map(({ id }) => `run:${id}`)]
        .flatMap((mailbox) => db.inbox.getUnreadMessages(mailbox))
        .filter((mail) => Date.parse(mail.delivered_at ?? '') > since - ANNOUNCED_BEFORE_MS)
      if (unread.length > 0) {
        db.inbox.markUnheldAsUndelivered(unread.map(({ id }) => id))
        this.deps.deliver(terminal.ptyId)
      }
    } catch {
      // The database can close before an unref'd timer runs; the mail stays unread for a check.
    }
  }
}
