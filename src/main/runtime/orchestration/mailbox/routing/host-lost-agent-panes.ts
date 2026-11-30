import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SleptMailRecord } from './mail-wake-obligation'
import { isLocalAgentResumeNote } from '../../../../../shared/workspace/lifecycle/workspace-sleep'
import { mailboxOwnerPane } from './mailbox-owner-pane'

type HostLostPane = { note: SleepingAgentSessionRecord; record: SleptMailRecord }

type HostLostDeps = {
  db: () => OrchestrationDb | null
  /** The pane's resume note in this machine's own session. */
  note: (paneKey: string) => SleepingAgentSessionRecord | undefined
  runsProcess: (paneKey: string) => boolean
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

  /** Mail reached a Run or Dispatch whose terminal is gone; `sleeping` panes keep their own wake. */
  noteOwner(mailbox: string, sleeping: (paneKey: string) => boolean): void {
    const db = this.deps.db()
    const pane = db ? mailboxOwnerPane(db, mailbox) : null
    const note = pane ? this.deps.note(pane) : undefined
    if (
      !pane ||
      note?.paneKey !== pane ||
      !isLocalAgentResumeNote(note) ||
      sleeping(pane) ||
      this.deps.runsProcess(pane) ||
      this.byPane.get(pane)?.note === note
    ) {
      return
    }
    this.byPane.set(pane, { note, record: { ...note, hostLost: true } })
    // Its first re-check also reads the Runs and Dispatches the pane owns.
    this.arrivals.add(pane)
  }

  /** The pane's wake record, or null once its note changed or a process runs there again. */
  record(paneKey: string): SleptMailRecord | null {
    const lost = this.byPane.get(paneKey)
    if (lost && (lost.note !== this.deps.note(paneKey) || this.deps.runsProcess(paneKey))) {
      this.byPane.delete(paneKey)
      this.arrivals.delete(paneKey)
      return null
    }
    return lost?.record ?? null
  }

  takeArrival(paneKey: string): boolean {
    return this.arrivals.delete(paneKey)
  }

  /** Drops panes whose note changed or that run a process again, so nothing stays watched for them. */
  prune(): void {
    for (const paneKey of this.panes()) {
      this.record(paneKey)
    }
  }
}
