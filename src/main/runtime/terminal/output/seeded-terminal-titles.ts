import type {
  RuntimePtyWorktreeRecord,
  RuntimeLeafRecord,
  RuntimePtyTitleTrackerEntry
} from '../records/runtime-terminal-state-records'
import {
  detectAgentStatusFromTitle,
  normalizeTerminalTitle
} from '#shared/agent-status/title/agent-title-status'

export type SeededTerminalTitlesHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getLeaves(ptyId: string): readonly RuntimeLeafRecord[]
  getOrCreateTracker(ptyId: string): RuntimePtyTitleTrackerEntry['tracker']
  nextObservation(): number
  setManagementTitle(pty: RuntimePtyWorktreeRecord, title: string, observedAt: number): void
  onChanged(ptyId: string): void
}

/** Gives a restored terminal the title its history last showed. */
export class SeededTerminalTitles {
  constructor(private readonly host: SeededTerminalTitlesHost) {}

  // Historical seeds update display status only, never live evidence, waiters or orchestration delivery.
  apply(ptyId: string, title: string): void {
    if (!title) {
      return
    }
    // Seed cold title trackers for completion/stale-working timers; observed live titles always win.
    this.host.getOrCreateTracker(ptyId).seedInitialTitle(title)
    const status = detectAgentStatusFromTitle(title)
    // Store normalized title evidence like live output; display clears still project over native working titles.
    const seededTitle = normalizeTerminalTitle(title)
    const pty = this.host.getPty(ptyId)
    if (pty) {
      const observedAt = this.host.nextObservation()
      pty.lastOscTitle = seededTitle
      pty.lastOscTitleAt = observedAt
      this.host.setManagementTitle(pty, seededTitle, observedAt)
      // A restored working title's next idle ends that turn, not an agent starting at rest.
      if (status === 'working') {
        pty.lastAgentStatusEndedTurn = true
      }
    }
    for (const leaf of this.host.getLeaves(ptyId)) {
      // Seed even non-agent titles so worktree.ps can reclassify instead of treating the pane as agentless.
      leaf.lastOscTitle = seededTitle
      leaf.lastOscTitleAt = this.host.nextObservation()
      if (status !== null) {
        leaf.lastAgentStatus = status
      }
    }
    this.host.onChanged(ptyId)
  }
}
