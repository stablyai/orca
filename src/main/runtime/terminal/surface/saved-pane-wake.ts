// Saved panes a host restart left without a process: listed by `terminal list`, started by `terminal wake`.
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { RuntimeTerminalWakeOutcome } from '../../../../shared/terminal/runtime/runtime-terminal-wake-contracts'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import type { SavedPaneReads } from '../query/runtime-terminal-list'
import { OrcaRuntimeWithRestoredHandlePaneStart } from './restored-handle-pane-start'
import { savedPaneLeaf } from './saved-pane-leaf'
import { refusesPaneResume } from '../../../agent-hooks/server/pane-agent-identity'
import { findPaneSleepingRecord } from '../../session-lifecycle/projection/pane-sleeping-record'
import { hookRowPaneResumeRecord } from '../../session-lifecycle/projection/hook-row-pane-resume-record'

export abstract class OrcaRuntimeWithSavedPaneWake extends OrcaRuntimeWithRestoredHandlePaneStart {
  /** What `listTerminals` needs to list saved panes and the conversation each resumes. */
  savedPaneReads(): SavedPaneReads {
    return {
      list: (worktreeId) => this.savedPanesWithoutTerminal(worktreeId),
      resumeSession: (leaf) => this.paneResumeSession(leaf)
    }
  }

  /** Terminal panes the host's tab lists show with no process behind them: what every client draws
   *  as a tab, though nothing runs in it until it is opened or woken. */
  protected async savedPanesWithoutTerminal(
    worktreeId: string | null
  ): Promise<RuntimeLeafRecord[]> {
    const options = { includeAgentSenders: false }
    if (worktreeId) {
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    }
    const snapshots = worktreeId
      ? [await this.getMobileSessionTabsForWorktree(worktreeId, undefined, options)]
      : await this.listAllMobileSessionTabs(undefined, options)
    return snapshots.flatMap((snapshot) =>
      snapshot.tabs.flatMap((tab) =>
        tab.type === 'terminal' && tab.status === 'pending-handle'
          ? [savedPaneLeaf(snapshot.worktree, tab)]
          : []
      )
    )
  }

  /** The agent conversation a pane resumes when it starts: its saved record, else the hook store's
   *  row for the pane, the two sources a start reads (resolvePaneOwnedResumeStartup). */
  protected paneResumeSession(leaf: RuntimeLeafRecord): { agent: string; id: string } | null {
    const paneKey = makePaneKey(leaf.tabId, leaf.leafId)
    const session = this.getWorkspaceSessionForWorktree(leaf.worktreeId)
    // Alias-aware, as a start reads it: a restored single-leaf tab can keep its record under `tabId:1`.
    const saved =
      findPaneSleepingRecord(session, leaf.worktreeId, {
        parentTabId: leaf.tabId,
        leafId: leaf.leafId
      })?.record ?? null
    // A pane whose agent the user ended starts as a plain shell, so it has no conversation to resume.
    if (refusesPaneResume(this.readPaneAgentIdentity(paneKey, saved))) {
      return null
    }
    const record =
      saved ??
      hookRowPaneResumeRecord({
        rows: this.getAgentProviderSessionRowsForPaneFn?.(paneKey) ?? [],
        worktreeId: leaf.worktreeId,
        tab: session?.tabsByWorktree?.[leaf.worktreeId]?.find((tab) => tab.id === leaf.tabId)
      })
    return record?.providerSession?.id
      ? { agent: record.agent, id: record.providerSession.id }
      : null
  }

  /** Starts a sleeping or never-started pane in place, headless: no window is shown or focused. */
  async wakeTerminal(handle: string): Promise<RuntimeTerminalWakeOutcome> {
    const slept = this.wakeSleptAgentHandle(handle, {})
    if (slept) {
      return { handle, outcome: 'woken', terminal: await slept }
    }
    const live = this.getLivePtyForHandle(handle)
    if (live && !live.pty.connected) {
      // A retained handle of a process that exited: nothing runs, and a wake must not say it does.
      throw new Error('terminal_exited')
    }
    if (live) {
      return { handle, outcome: 'already-live', terminal: handle }
    }
    const record = this.handles.get(handle)
    if (!record) {
      throw new Error('terminal_not_found')
    }
    const pane = { worktreeId: record.worktreeId, tabId: record.tabId, leafId: record.leafId }
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      const started = await this.ensureRestoredPaneStarted(pane, { wslUserAct: true })
      const pty = started ? this.ptysById.get(started.id) : undefined
      if (!pty) {
        throw new Error('terminal_not_started')
      }
      return { handle, outcome: 'woken', terminal: this.issuePtyHandle(pty) }
    }
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(pane.worktreeId)
    await this.refreshMobileSessionPtyRecords(pane.worktreeId)
    const published = await this.getMobileSessionTabsForWorktree(pane.worktreeId, undefined, {
      includeAgentSenders: false
    })
    const shown = published.tabs.find(
      (tab) =>
        tab.type === 'terminal' && tab.parentTabId === pane.tabId && tab.leafId === pane.leafId
    )
    if (shown?.type === 'terminal' && shown.status === 'ready') {
      return { handle, outcome: 'already-live', terminal: shown.terminal }
    }
    const tab = this.mobileSessionTabsByWorktree
      .get(pane.worktreeId)
      ?.tabs.find(
        (candidate) =>
          candidate.type === 'terminal' &&
          candidate.parentTabId === pane.tabId &&
          candidate.leafId === pane.leafId
      )
    if (tab?.type !== 'terminal') {
      throw new Error('tab_not_found')
    }
    // As a paired client's open of the tab: the user's act, drawn by whoever shows it, never the host window's focus.
    const created = await this.materializePendingMobileSessionTerminal(pane.worktreeId, tab, {
      automatic: false,
      targetsHost: false,
      wslUserAct: true,
      sessionId: tab.ptyId ?? tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId] ?? undefined
    })
    const pty = created.tab.ptyId ? this.ptysById.get(created.tab.ptyId) : undefined
    if (!pty) {
      throw new Error('terminal_not_started')
    }
    return { handle, outcome: 'woken', terminal: this.issuePtyHandle(pty) }
  }
}
