import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type { CrewChanges } from '../../crew/crew-changes'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import { HeldWorktreePublication } from './held-worktree-publication'
import type { MailWakeLaunches } from './mail-wake-launches'
import { mailWakeObligation, type SleptMailRecord } from './mail-wake-obligation'
import { retryOnHostConnect, SleepingMailCrewWatch } from './sleeping-mail-crew-watch'
import {
  SleepingMailPasses,
  type SleepingMailPass,
  type SleepingMailScope
} from './sleeping-mail-passes'
import * as inboxes from './sleeping-mail-owner-mailboxes'
import type { SleptAgentWakes } from './slept-agent-wakes'
import { SleptMailboxWake } from './slept-mailbox-wake'
import type { SleptPaneRecords } from './slept-pane-records'
import type { SleptPaneResumer } from './slept-pane-resume'

export type SleepingMailHost = {
  newWorkPaused: () => boolean
  getDb(): OrchestrationDb | null
  /** Opens a database that already exists, so its restored mail is found. */
  openDb(): void
  getWaiters(mailbox: string): ReadonlySet<OrchestrationMessageWaiter> | undefined
  paneOfHandle(handle: string): string | null
  getAgentWakes(): Pick<SleptAgentWakes, 'holds' | 'recordChanged'>
  queueWake(worktreeId: string, run: () => Promise<boolean>): Promise<boolean>
  sendHeldWorktrees: ConstructorParameters<typeof HeldWorktreePublication>[1]
  readonly changes: {
    getCrew(): CrewChanges
    onClientEvent(listener: (event: RuntimeClientEvent) => void): unknown
    onAgentRowChanged(listener: (paneKey: string) => void): unknown
  }
}

/** Mail for agents that sleep: finds what each is owed, wakes it once, and says which workspaces hold some. */
export class SleepingMail {
  private watching = false

  readonly wake = new SleptMailboxWake({
    db: () => this.host.getDb(),
    record: (paneKey) => this.record(paneKey),
    handlePane: (mailbox) => this.host.paneOfHandle(mailbox),
    currentPane: (recorded) => this.records.index.currentPane(recorded),
    waiters: (mailbox) => this.host.getWaiters(mailbox),
    prepare: async (record) => {
      const prepareOnly = { prepareOnly: true }
      if (!(await this.resumer.resume(record.worktreeId, record.paneKey, prepareOnly))) {
        throw new Error('Open the workspace to resume the agent')
      }
    },
    wake: (record) => this.wakePane(record)
  })

  readonly heldWorktrees = new HeldWorktreePublication(this.wake, (change) =>
    this.host.sendHeldWorktrees(change)
  )

  private readonly crewWatch = new SleepingMailCrewWatch(
    () => this.host.changes.getCrew(),
    (scope) => this.publish(scope),
    () => this.wake.trackedMailboxes()
  )

  private readonly passes = new SleepingMailPasses({
    check: (pass) => this.check(pass),
    finished: () => {
      this.heldWorktrees.publish()
      this.crewWatch.sync(this.owesAny())
    }
  })

  constructor(
    private readonly host: SleepingMailHost,
    private readonly records: SleptPaneRecords,
    private readonly launches: MailWakeLaunches,
    private readonly resumer: SleptPaneResumer
  ) {}

  /** Starts following sleepers the first time anything asks about their mail. */
  watch(): void {
    if (this.watching) {
      return
    }
    this.watching = true
    this.records.load(this.reindex)
    retryOnHostConnect(
      (listener) => this.host.changes.onClientEvent(listener),
      (host) => this.retry(undefined, host)
    )
    this.host.changes.onAgentRowChanged((paneKey) => this.launches.check(paneKey))
    this.crewWatch.sync(this.owesAny())
    this.records.watch(this.reindex, (changed) => {
      for (const pane of changed) {
        this.launches.check(pane)
        this.host.getAgentWakes().recordChanged(pane)
      }
      if (changed.size) {
        this.crewWatch.sync(this.owesAny())
        queueMicrotask(() => this.publish({ panes: changed }))
      }
    })
  }

  private readonly reindex = (paneKey: string): void => this.wake.refreshPane(paneKey)

  /** The wake attempt holding the pane, else its saved sleep record. */
  record(paneKey: string): SleptMailRecord | null {
    return this.launches.attempts.get(paneKey) ?? this.records.get(paneKey) ?? null
  }

  owesAny(): boolean {
    return (
      this.records.index.records.size > 0 ||
      this.launches.attempts.size > 0 ||
      this.wake.hasTrackedMail
    )
  }

  request(mailbox: string, reservedTypes?: ReadonlySet<string>): void {
    this.watch()
    if (this.owesAny() && !this.host.newWorkPaused()) {
      this.wake.request(mailbox, reservedTypes)
      this.heldWorktrees.publish()
    }
  }

  /** A window (re)load re-announces the held set and re-checks every sleeper; a host coming back
   *  can only unblock a wake that failed, so it re-checks just the tracked mailboxes (a named
   *  host's own, when the edge names one). */
  retry(paneKey?: string, hostEdge: boolean | string = false): void {
    this.watch()
    const onHost = typeof hostEdge === 'string' ? this.records.on(hostEdge) : undefined
    this.wake.retryFailed(paneKey, onHost)
    if (paneKey === undefined && !hostEdge) {
      this.heldWorktrees.reset()
    }
    this.host.openDb()
    const tracked = () => ({ mailboxes: this.wake.trackedMailboxes(onHost), panes: [] })
    const scope = paneKey !== undefined ? { panes: [paneKey] } : hostEdge ? tracked() : undefined
    this.publish(scope, true)
  }

  publish(scope?: SleepingMailScope, urgent = false): void {
    this.passes.request(scope, urgent)
  }

  private check({ full, mailboxes, panes }: SleepingMailPass): void {
    const { wake, launches } = this
    launches.attempts.load()
    if (!this.host.getDb() || !this.owesAny()) {
      return
    }
    const sleepers = () =>
      new Set([...this.records.index.records.keys(), ...launches.attempts.panes()])
    wake.inPass(() => {
      const affected = full
        ? inboxes.reconcileSleepingMail(wake, sleepers(), this.inboxesOf, mailboxes)
        : inboxes.refreshSleepingMailScope(wake, mailboxes, panes, this.inboxesOf)
      for (const pane of affected) {
        const attempt = launches.attempts.get(pane)
        if (
          attempt &&
          !this.host.getAgentWakes().holds(pane) &&
          (!wake.owesPane(pane) || launches.isLost(attempt))
        ) {
          launches.settle(attempt)
        }
        for (const mailbox of this.host.newWorkPaused() ? [] : wake.mailboxesForPane(pane)) {
          wake.request(mailbox)
        }
      }
    })
  }

  private readonly inboxesOf = (paneKey: string): string[] =>
    inboxes.sleepingPaneInboxes(
      this.host.getDb(),
      paneKey,
      this.record(paneKey),
      this.records.index.takeArrival(paneKey)
    )

  // Main starts a pane its layout owns, under this attempt's id; the window resumes the rest.
  private async wakePane(record: SleptMailRecord): Promise<boolean> {
    const { launches } = this
    const stop = new AbortController()
    const confirmed = launches.waitForConfirmation(record, stop.signal)
    let claimedId: string | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      const accepted = await this.host.queueWake(record.worktreeId, async () => {
        const current = this.record(record.paneKey)
        if (
          // Paused while it waited in the queue: lifting the pause retries every failed wake.
          this.host.newWorkPaused() ||
          !current ||
          !this.wake.owesPane(record.paneKey) ||
          mailWakeObligation(current) === 'manual' ||
          current.capturedAt !== record.capturedAt
        ) {
          return false
        }
        // A wake already attempted for this mail is not started again automatically.
        if (current.mailWake || launches.isPaneConnected(current.paneKey)) {
          return false
        }
        const claimed = launches.attempts.claim(current)
        if (!claimed) {
          return false
        }
        claimedId = claimed.mailWake?.id
        const launch = { launchToken: claimed.mailWake?.id }
        const resumed = await this.resumer
          .resume(current.worktreeId, current.paneKey, launch)
          .catch(() => false)
        if (!resumed) {
          // Nothing was launched, so a later edge may wake this pane again.
          launches.settle(claimed)
        }
        return resumed
      })
      if (!accepted) {
        return false
      }
      launches.check(record.paneKey)
      timeout = setTimeout(() => stop.abort(), 30_000)
      void launches.probeForeground(record.paneKey, stop.signal)
      const woke = await confirmed
      const attempt = launches.attempts.get(record.paneKey)
      // A window that answered but never launched under this attempt leaves no process to wait for.
      if (
        !woke &&
        attempt &&
        attempt.mailWake?.id === claimedId &&
        !launches.attempts.stampLaunch(attempt).mailWake?.attempt
      ) {
        launches.settle(attempt)
      }
      return woke
    } finally {
      clearTimeout(timeout)
      stop.abort()
    }
  }
}
