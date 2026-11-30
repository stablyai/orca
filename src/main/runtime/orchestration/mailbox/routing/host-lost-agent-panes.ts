import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SleptMailRecord } from './mail-wake-obligation'
import { isLocalAgentResumeNote } from '../../../../../shared/workspace/lifecycle/workspace-sleep'
import { mailboxOwnerPane } from './mailbox-owner-pane'
import { sameWake } from './sleeping-mail-record-index'
import { isNativeLocalWorkspace } from './native-local-workspace'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'

type HostLostPane = { note: SleepingAgentSessionRecord; record: SleptMailRecord }

type HostLostDeps = {
  db: () => OrchestrationDb | null
  /** The pane's resume note in this machine's own session. */
  note: (paneKey: string) => SleepingAgentSessionRecord | undefined
  runsProcess: (paneKey: string) => boolean
  store: () => RuntimeStore | null | undefined
  /** The person put this workspace to sleep; its panes wait for it to wake. */
  asleep: (worktreeId: string) => boolean
  /** A pane whose wake another record already holds. */
  owned: (paneKey: string) => boolean
  /** Re-checks panes whose standing changed: a noted pane's arrival, a dropped pane's held mail. */
  recheck: (paneKeys: string[]) => void
}

/** Agent panes whose process went with the terminal host (a reboot or daemon crash), found when mail
 *  reached their absent terminal. Each stands while its pane's resume note is unchanged and the pane
 *  runs no process, so mail wakes it the way it wakes a slept agent. */
export class HostLostAgentPanes {
  private readonly byPane = new Map<string, HostLostPane>()
  private readonly arrivals = new Set<string>()

  constructor(private readonly deps: HostLostDeps) {}

  get size(): number {
    return this.byPane.size
  }

  panes(): string[] {
    return [...this.byPane.keys()]
  }

  /** Mail reached a Run or Dispatch whose terminal is gone. */
  noteOwner(mailbox: string): void {
    const db = this.deps.db()
    const pane = db ? mailboxOwnerPane(db, mailbox) : null
    const note = pane ? this.deps.note(pane) : undefined
    if (
      !pane ||
      note?.paneKey !== pane ||
      !isLocalAgentResumeNote(note) ||
      this.deps.asleep(note.worktreeId) ||
      !isNativeLocalWorkspace(this.deps.store(), note.worktreeId, note.tabId) ||
      this.deps.owned(pane) ||
      this.deps.runsProcess(pane) ||
      this.stands(pane, note)
    ) {
      return
    }
    this.byPane.set(pane, { note, record: { ...note, hostLost: true } })
    // Its first re-check also reads the Runs and Dispatches the pane owns.
    this.arrivals.add(pane)
    this.deps.recheck([pane])
  }

  /** The pane's wake record, or null once its note changed or a process runs there again. */
  record(paneKey: string): SleptMailRecord | null {
    const lost = this.byPane.get(paneKey)
    const note = this.deps.note(paneKey)
    if (lost && (!note || !this.stands(paneKey, note) || this.deps.runsProcess(paneKey))) {
      this.drop(paneKey)
      return null
    }
    return lost?.record ?? null
  }

  /** Every session write copies each note, so an unchanged note is matched by content. */
  private stands(paneKey: string, note: SleepingAgentSessionRecord): boolean {
    const lost = this.byPane.get(paneKey)
    return lost !== undefined && sameWake(lost.note, note)
  }

  private drop(paneKey: string): void {
    this.byPane.delete(paneKey)
    this.arrivals.delete(paneKey)
  }

  /** After a pass, a pane that was checked, owes no mail and holds no wake stops being watched. */
  dropSettled(owes: (paneKey: string) => boolean): void {
    for (const paneKey of this.panes()) {
      if (!this.arrivals.has(paneKey) && !owes(paneKey) && !this.deps.owned(paneKey)) {
        this.drop(paneKey)
      }
    }
  }

  has(paneKey: string): boolean {
    return this.byPane.has(paneKey)
  }

  takeArrival(paneKey: string): boolean {
    return this.arrivals.delete(paneKey)
  }

  /** Drops panes whose note changed or that run a process again, and re-checks their mail. */
  prune(): void {
    const dropped = this.panes().filter((paneKey) => this.record(paneKey) === null)
    if (dropped.length > 0) {
      this.deps.recheck(dropped)
    }
  }
}
