import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import { statusHarnessOf } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentPresenceChecks } from '../exits/agent-presence-checks'
import type { HookStatusRows } from './hook-status-rows'
import type { EnrichedAgentHookEventPayload } from './status-row-types'
import type { TerminalEvidenceRefresh } from './terminal-evidence-refresh'

const CHECK_EVERY_MS = 60_000
const MAX_MISSES = 10
const RENEW_AFTER_MS = AGENT_STATUS_STALE_AFTER_MS - MAX_MISSES * CHECK_EVERY_MS

type Row = EnrichedAgentHookEventPayload

/** Renews a waiting Claude row no program report renews: tmux drops the report, and a restart forgets
 *  it. The dialog must still end the screen and the hook's process must still run, since a killed
 *  Claude leaves its dialog painted and a dismissed dialog leaves Claude running. */
export class OpenDialogRenewals {
  private timer: ReturnType<typeof setTimeout> | null = null
  private endsInDialog: ((paneKey: string) => Promise<boolean>) | null = null
  /** Moves on every stop, so a check still awaiting its reads ends there. */
  private generation = 0
  /** Failed looks per row; any new report starts over, also one that keeps the row. */
  private readonly misses = new WeakMap<Row, number>()

  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'get' | 'entries'>
      presence: Pick<AgentPresenceChecks, 'check'>
      refresh: Pick<TerminalEvidenceRefresh, 'refresh'>
    }
  ) {}

  setDialogReader(endsInDialog: (paneKey: string) => Promise<boolean>): void {
    this.endsInDialog = endsInDialog
    this.arm()
  }

  /** A running timer stands: this row is due after every row it already waits for. */
  followRow(row: Row | null | undefined): void {
    if (!row) {
      return
    }
    this.misses.delete(row)
    if (!this.timer && this.mayRenew(row)) {
      this.arm()
    }
  }

  /** Sleeps until the first waiting row is due; without one, nothing runs. */
  arm(): void {
    this.stop()
    const dueAt = Math.min(...this.waitingRows().map((row) => this.dueAt(row)))
    if (this.endsInDialog && dueAt !== Infinity) {
      const delay = Math.max(CHECK_EVERY_MS, dueAt - Date.now())
      this.timer = setTimeout(() => void this.check(), delay)
      this.timer.unref?.()
    }
  }

  stop(): void {
    this.generation += 1
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private async check(): Promise<void> {
    const { generation } = this
    const current = (): boolean => this.generation === generation
    for (const row of this.waitingRows()) {
      if (!current()) {
        return
      }
      if (this.dueAt(row) <= Date.now() && !(await this.renew(row, current).catch(() => false))) {
        this.misses.set(row, (this.misses.get(row) ?? 0) + 1)
      }
    }
    if (current()) {
      this.arm()
    }
  }

  private async renew(row: Row, current: () => boolean): Promise<boolean> {
    // The screen is read again last, so an answer given during the process check counts.
    if (
      !(await this.endsInDialog?.(row.paneKey)) ||
      (await this.parts.presence.check(row.paneKey)) !== 'live' ||
      !(await this.endsInDialog?.(row.paneKey)) ||
      !current() ||
      this.parts.rows.get(row.paneKey) !== row
    ) {
      return false
    }
    // A replay, since the person was already told of this wait, maybe before a restart.
    this.parts.refresh.refresh(row, undefined, { restatesHookRow: true }, 'republishAsReplay')
    // A refused refresh keeps the row due, so it must count as a miss.
    return this.parts.rows.get(row.paneKey) !== row
  }

  private waitingRows(): Row[] {
    return Array.from(this.parts.rows.entries(), ([, row]) => row).filter((row) =>
      this.mayRenew(row)
    )
  }

  private mayRenew(row: Row): boolean {
    return (
      statusHarnessOf(row.payload) === 'claude' &&
      (row.payload.state === 'waiting' || row.payload.state === 'blocked') &&
      row.connectionId === null &&
      row.providerSessionOnly !== true &&
      row.agentPresence?.process !== undefined &&
      row.agentPresence.ended !== true &&
      (this.misses.get(row) ?? 0) < MAX_MISSES
    )
  }

  private dueAt(row: Row): number {
    return row.restoredUnconfirmed ? 0 : (row.evidenceObservedAt ?? row.receivedAt) + RENEW_AFTER_MS
  }
}
