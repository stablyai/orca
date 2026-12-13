import type { MailboxWakeScheduler } from '../mailbox-wake-scheduler'
import { mailboxOwnerPane } from './mailbox-owner-pane'
import { SleepingMailHeldWorkspaces } from './sleeping-mail-held-workspaces'
import { agentProviderSessionsEqual } from '../../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { mailWakeObligation, type SleptMailRecord } from './mail-wake-obligation'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  selectOrchestrationPointerSequence,
  type OrchestrationMessageWaiter
} from '../terminal-pointer/mailbox-pointer-eligibility'

type WakeDeps = {
  wakeScheduler?: MailboxWakeScheduler
  db: () => OrchestrationDb | null
  record: (paneKey: string) => SleptMailRecord | null
  waiters: (mailbox: string) => ReadonlySet<OrchestrationMessageWaiter> | undefined
  prepare: (record: SleptMailRecord) => Promise<void>
  wake: (record: SleptMailRecord) => Promise<boolean>
  /** The slept pane a terminal handle's own mailbox reaches; Run and Dispatch mailboxes resolve from the db. */
  handlePane?: (mailbox: string) => string | null
  /** The sleeping pane a Run or Dispatch's recorded owner key names now, after a pane move. */
  currentPane?: (recorded: string) => string
}

type SleptBatch = { record: SleptMailRecord; sequence: number }

/** Durable mail derives the obligation; only a proven wake suppresses the same unconsumed batch. */
export class SleptMailboxWake {
  private readonly pending = new Map<
    string,
    { mailbox: string; reservedTypes?: ReadonlySet<string> }
  >()
  private readonly inFlight = new Map<string, number>()
  private readonly succeeded = new Map<string, { paneKey: string; sequence: number }>()
  private readonly failed = new Map<string, number>()
  private readonly owed = new Map<string, { paneKey: string; sequence: number }>()
  private readonly byPane = new Map<string, Set<string>>()
  private readonly attempted = new Map<string, { record: SleptMailRecord; sequence: number }>()
  private readonly held = new Map<string, string>()
  readonly heldWorkspaces = new SleepingMailHeldWorkspaces()
  private active = 0
  /** Mailboxes a publication pass already refreshed; its wake requests reuse that read. */
  private passRefreshed: Set<string> | null = null
  get heldVersion(): number {
    return this.heldWorkspaces.version
  }

  constructor(private readonly deps: WakeDeps) {}

  private ownerPane(db: OrchestrationDb, mailbox: string): string | null {
    const pane = mailboxOwnerPane(db, mailbox)
    return pane
      ? (this.deps.currentPane?.(pane) ?? pane)
      : (this.deps.handlePane?.(mailbox) ?? null)
  }

  failedToWake(record: SleptMailRecord): boolean {
    return this.failed.get(record.paneKey) === record.capturedAt
  }

  batch(mailbox: string, reservedTypes?: ReadonlySet<string>) {
    const db = this.deps.db()
    const paneKey = db ? this.ownerPane(db, mailbox) : null
    const record = paneKey ? this.deps.record(paneKey) : null
    if (!db || !record || !mailWakeObligation(record)) {
      return null
    }
    const sequence = this.selection(mailbox, reservedTypes, paneKey ?? undefined)?.sequence
    return sequence === undefined ? null : { record, sequence }
  }

  /** `owner`: the owner pane the caller already read, so the Run or Dispatch is read once. */
  private selection(mailbox: string, reservedTypes?: ReadonlySet<string>, owner?: string) {
    const db = this.deps.db()
    const paneKey = owner ?? (db && this.ownerPane(db, mailbox))
    if (
      !db ||
      !paneKey ||
      (!mailWakeObligation(this.deps.record(paneKey)) && !this.succeeded.has(mailbox))
    ) {
      return null
    }
    const sequence = selectOrchestrationPointerSequence({
      db,
      mailboxHandle: mailbox,
      waiters: this.deps.waiters(mailbox),
      reservedTypes
    })
    return sequence === undefined ? null : { paneKey, sequence }
  }

  refresh(mailbox: string): string[] {
    this.passRefreshed?.add(mailbox)
    const before = this.owed.get(mailbox)
    const selection = this.selection(mailbox)
    const next =
      selection && mailWakeObligation(this.deps.record(selection.paneKey)) ? selection : null
    if (before) {
      const handles = this.byPane.get(before.paneKey)
      handles?.delete(mailbox)
      if (!handles?.size) {
        this.byPane.delete(before.paneKey)
      }
    }
    this.owed.delete(mailbox)
    if (next) {
      this.owed.set(mailbox, next)
      const handles = this.byPane.get(next.paneKey) ?? new Set<string>()
      handles.add(mailbox)
      this.byPane.set(next.paneKey, handles)
    }
    const success = this.succeeded.get(mailbox)
    if (
      !selection ||
      success?.paneKey !== selection.paneKey ||
      success.sequence !== selection.sequence
    ) {
      this.succeeded.delete(mailbox)
    }
    const attempted = this.attempted.get(mailbox)
    if (!next || (attempted && attempted.record.paneKey !== next.paneKey)) {
      this.attempted.delete(mailbox)
    }
    if (before && !this.byPane.has(before.paneKey)) {
      this.failed.delete(before.paneKey)
    }
    if (before) {
      this.refreshPane(before.paneKey)
    }
    if (next) {
      this.refreshPane(next.paneKey)
    }
    return [...new Set([...(before ? [before.paneKey] : []), ...(next ? [next.paneKey] : [])])]
  }

  get hasTrackedMail(): boolean {
    return this.owed.size > 0 || this.attempted.size > 0 || this.succeeded.size > 0
  }

  /** The mailboxes owed to, or already woken for, sleepers; with `onHost`, only those whose pane it names. */
  trackedMailboxes(onHost: (paneKey: string) => boolean = () => true): string[] {
    const tracked = [...this.owed, ...this.succeeded]
    return tracked.flatMap(([mailbox, { paneKey }]) => (onHost(paneKey) ? [mailbox] : []))
  }

  /** An availability edge: panes whose wake failed may be tried again; a pane's own edge, only it;
   *  a host's edge (`onHost`), only its panes. */
  retryFailed(paneKey?: string, onHost: (paneKey: string) => boolean = () => true): void {
    for (const failed of paneKey === undefined ? [...this.failed.keys()] : [paneKey]) {
      void (onHost(failed) && this.failed.delete(failed))
    }
  }

  /** Runs one publication pass: a wake it requests reuses the pass's own read of that mailbox. */
  inPass<T>(pass: () => T): T {
    this.passRefreshed = new Set()
    try {
      return pass()
    } finally {
      this.passRefreshed = null
    }
  }

  hasObligation(paneKey: string): boolean {
    return !!mailWakeObligation(this.deps.record(paneKey))
  }

  mailboxesForPane(paneKey: string): readonly string[] {
    return [...(this.byPane.get(paneKey) ?? [])]
  }

  owesPane(paneKey: string): boolean {
    for (const mailbox of this.mailboxesForPane(paneKey)) {
      this.refresh(mailbox)
      if (this.batch(mailbox)?.record.paneKey === paneKey) {
        return true
      }
    }
    return false
  }

  refreshPane(paneKey: string): void {
    const previous = this.held.get(paneKey)
    const record = this.deps.record(paneKey)
    const next =
      this.byPane.has(paneKey) && mailWakeObligation(record) ? record?.worktreeId : undefined
    if (previous === next) {
      return
    }
    this.heldWorkspaces.move(previous, next)
    this.held.delete(paneKey)
    if (next) {
      this.held.set(paneKey, next)
    }
    if (!record) {
      this.failed.delete(paneKey)
    }
  }

  heldWorktrees(): string[] {
    return this.heldWorkspaces.worktrees()
  }

  confirmed(record: SleptMailRecord): void {
    for (const mailbox of this.mailboxesForPane(record.paneKey)) {
      const attempt = this.attempted.get(mailbox)
      if (
        !attempt ||
        attempt.record.worktreeId !== record.worktreeId ||
        attempt.record.agent !== record.agent ||
        (attempt.record.connectionId ?? null) !== (record.connectionId ?? null) ||
        attempt.record.capturedAt !== record.capturedAt ||
        (attempt.record.mailWake && attempt.record.mailWake.id !== record.mailWake?.id) ||
        !agentProviderSessionsEqual(
          record.agent,
          record.providerSession,
          attempt.record.providerSession
        )
      ) {
        continue
      }
      this.refresh(mailbox)
      if (this.owed.get(mailbox)?.paneKey === record.paneKey) {
        this.succeeded.set(mailbox, { paneKey: record.paneKey, sequence: attempt.sequence })
        this.failed.delete(record.paneKey)
      }
      this.attempted.delete(mailbox)
    }
  }

  request(mailbox: string, reserved?: ReadonlySet<string>): void {
    // An empty reservation selects the same batch as none, so it reuses the refresh's read too.
    const reservedTypes = reserved?.size ? reserved : undefined
    if (reservedTypes || !this.passRefreshed?.has(mailbox)) {
      this.refresh(mailbox)
    }
    // Without reservations the refresh already selected this batch, so the owner is read once.
    const owed = reservedTypes ? undefined : this.owed.get(mailbox)
    const record = owed && this.deps.record(owed.paneKey)
    const batch = reservedTypes
      ? this.batch(mailbox, reservedTypes)
      : record && owed && { record, sequence: owed.sequence }
    // Only an untried automatic obligation starts a wake; a retained attempt or failure waits for an edge.
    if (
      !batch ||
      mailWakeObligation(batch.record) !== 'automatic' ||
      this.failedToWake(batch.record) ||
      (this.succeeded.get(mailbox)?.paneKey === batch.record.paneKey &&
        this.succeeded.get(mailbox)?.sequence === batch.sequence)
    ) {
      return
    }
    const paneKey = batch.record.paneKey
    if (this.inFlight.get(paneKey) === batch.sequence) {
      return
    }
    this.pending.set(paneKey, { mailbox, reservedTypes })
    this.drain()
  }

  private drain(): void {
    while (this.active < 2 && this.pending.size) {
      let next: [string, { mailbox: string; reservedTypes?: ReadonlySet<string> }] | undefined
      for (const entry of this.pending) {
        if (!this.inFlight.has(entry[0])) {
          next = entry
          break
        }
      }
      if (!next) {
        return
      }
      const [paneKey, request] = next
      this.pending.delete(paneKey)
      // The run starts in this same turn, so this read is also its first one.
      const before = this.batch(request.mailbox, request.reservedTypes)
      this.inFlight.set(paneKey, before?.sequence ?? -1)
      this.active++
      void this.run(request.mailbox, before, request.reservedTypes)
        .catch(() => undefined)
        .finally(() => {
          this.inFlight.delete(paneKey)
          this.active--
          this.drain()
        })
    }
  }

  private async run(mailbox: string, before: SleptBatch | null, reserved?: ReadonlySet<string>) {
    if (
      !before ||
      mailWakeObligation(before.record) !== 'automatic' ||
      // A request queued behind a refused attempt waits for the same availability edge.
      this.failedToWake(before.record) ||
      (this.succeeded.get(mailbox)?.paneKey === before.record.paneKey &&
        this.succeeded.get(mailbox)?.sequence === before.sequence)
    ) {
      return
    }
    // Keep the durable wake obligation visible, but don't start a sleeping agent
    // for a partial batch. Preparation itself can start work, so gate before it.
    if (this.deps.wakeScheduler?.holdsSleeper(mailbox, this.deps, reserved)) {
      return
    }
    this.failed.delete(before.record.paneKey)
    try {
      await this.deps.prepare(before.record)
    } catch (error) {
      // A refused or unanswered prepare waits for an availability edge like a failed wake.
      this.failed.set(before.record.paneKey, before.record.capturedAt)
      throw error
    }
    const current = this.batch(mailbox, reserved)
    if (
      !current ||
      current.record.paneKey !== before.record.paneKey ||
      mailWakeObligation(current.record) !== 'automatic' ||
      this.deps.wakeScheduler?.holdsSleeper(mailbox, this.deps, reserved)
    ) {
      return
    }
    this.attempted.set(mailbox, { record: current.record, sequence: current.sequence })
    const succeeded = await this.deps.wake(current.record).catch(() => false)
    this.refresh(mailbox)
    if (this.owed.get(mailbox)?.paneKey !== current.record.paneKey) {
      return
    }
    if (succeeded) {
      if (this.owed.get(mailbox)?.sequence === current.sequence) {
        this.succeeded.set(mailbox, { paneKey: current.record.paneKey, sequence: current.sequence })
      }
      this.failed.delete(current.record.paneKey)
      this.attempted.delete(mailbox)
    } else if (this.deps.record(current.record.paneKey)) {
      this.failed.set(current.record.paneKey, current.record.capturedAt)
    }
  }
}
