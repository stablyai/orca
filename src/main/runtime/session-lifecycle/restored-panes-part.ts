import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { errorMessage } from '#shared/errors/error-message'
import { parseWslDistroHold } from '#shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import type { NewerDaemonReopenResult } from '#shared/terminal/daemon/newer-daemon-hold'
import { reopenNewerDaemonTerminals } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import {
  isPublishedHeld,
  panesRefusedOffline,
  reopenHeldPanes
} from '../terminal/recovery/held-pane-reopen'
import {
  PaneStarter,
  type RestoredPane,
  type RestoredPaneTrigger,
  type StartedPty
} from '../terminal/recovery/restored-pane-start'
import { startPaneForLayoutCommand } from './layout-command-pane-start'
import { mainHoldsSleptPane } from './projection/slept-workspace-wake'
import { storedPaneBindingForTab, storedPaneResumeRecordIn } from './projection/stored-pane-binding'
import { RestoredPaneTerminals } from './restored-pane-terminals'
import type { RestoredPanes, RestoredPanesDeps } from './restored-panes-contract'

export class RestoredPanesPart implements RestoredPanes {
  private starter: PaneStarter | null = null
  private readonly terminals: RestoredPaneTerminals
  private readonly sleptPaneLayout = {
    hostIdsForTab: (worktreeId: string, tabId: string) =>
      this.deps.sessions.sessionHostIdsOfTab(worktreeId, tabId),
    binding: (pane: RestoredPane) => this.storedPaneBinding(pane)
  }

  constructor(private readonly deps: RestoredPanesDeps) {
    this.terminals = new RestoredPaneTerminals(deps, (ptyId) =>
      this.paneStarter().wasReplaced(ptyId)
    )
  }

  get openedPaneStarter(): PaneStarter | null {
    return this.starter
  }

  /** Every start of a main-owned pane goes through this one per-pane starter. */
  paneStarter(): PaneStarter {
    this.starter ??= this.openPaneStarter()
    return this.starter
  }

  /** Start once if no terminal exists; all workspace wakes and non-window restore triggers use this in main-owned layouts. Null if main no longer holds the pane. */
  ensureRestoredPaneStarted(
    pane: RestoredPane,
    trigger: RestoredPaneTrigger = {}
  ): Promise<StartedPty | null> {
    return this.paneStarter().ensureStarted(pane, trigger)
  }

  startPaneWith<T>(
    pane: RestoredPane,
    run: () => Promise<T>,
    ptyIdOf: (result: T) => string | null | undefined
  ): Promise<T> | null {
    return this.paneStarter().startWith(pane, run, ptyIdOf)
  }

  startLayoutCommandPane(
    command: WindowLayoutCommand,
    pane: RestoredPane
  ): Promise<StartedPty | null> {
    return startPaneForLayoutCommand(this.deps, command, (trigger) =>
      this.ensureRestoredPaneStarted(pane, trigger)
    )
  }

  async settledPaneStart(
    pane: RestoredPane
  ): Promise<{ ptyId: string | null | undefined; consumed: boolean }> {
    const starter = this.paneStarter()
    const paneKey = makePaneKey(pane.tabId, pane.leafId)
    const replacement = await starter.settled(pane)
    const stored = this.storedPaneBinding(pane)
    const bound =
      stored && (replacement === null || this.deps.ptyHost.isPtyStopRequested(stored))
        ? undefined
        : stored
    return {
      ptyId: bound === null ? null : (starter.liveStart(paneKey) ?? bound),
      consumed: bound !== null && starter.isSpent(pane, bound)
    }
  }

  /** A paired desktop's Reopen of the panes main publishes held. */
  reopenHeldTerminalPanes(panes: readonly RestoredPane[]): Promise<NewerDaemonReopenResult> {
    // Why the published layout: its status is the one the desktop's banner showed.
    const { snapshot, unsubscribe } = this.deps.layout.subscribeWorkspaceLayouts(() => {})
    unsubscribe()
    const published = snapshot.map((entry) => entry.layout)
    return reopenHeldPanes(panes, {
      isHeld: (pane) => isPublishedHeld(published, pane),
      stopNewerDaemons: () => reopenNewerDaemonTerminals().then((result) => result.reopened),
      start: async (pane) => (await this.ensureRestoredPaneStarted(pane))?.id ?? null
    })
  }

  /** Panes refused while the WSL bridge was offline start as at launch: never for a stopped distro. */
  startPanesRefusedOffline(): void {
    const { snapshot, unsubscribe } = this.deps.layout.subscribeWorkspaceLayouts(() => {})
    unsubscribe()
    for (const pane of panesRefusedOffline(snapshot.map((entry) => entry.layout))) {
      // A layout command's ruling, as a refused new tab counts as spent for this run.
      this.ensureRestoredPaneStarted(pane, { automatic: true, byLayoutCommand: true }).catch(
        (error: unknown) => {
          // A stopped distro's pane is expected to stay closed: it shows the Start card.
          if (!parseWslDistroHold(errorMessage(error))) {
            console.warn('[terminal] a pane stayed closed:', errorMessage(error))
          }
        }
      )
    }
  }

  storedPaneBinding(pane: RestoredPane): string | null | undefined {
    const { host, sessions } = this.deps
    return storedPaneBindingForTab(
      pane,
      (worktreeId, tabId) => sessions.sessionHostIdsOfTab(worktreeId, tabId),
      (hostId) => host.store?.getWorkspaceSession(hostId),
      (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId)
    )
  }

  isRestoredPaneBoundTo(pane: RestoredPane, ptyId: string): boolean {
    return this.storedPaneBinding(pane) === ptyId
  }

  mainHoldsSleptPane(worktreeId: string, paneKey: string): boolean {
    return mainHoldsSleptPane(this.sleptPaneLayout, worktreeId, paneKey)
  }

  ptyStillLive(ptyId: string, incarnation: string | null | undefined): boolean {
    const pty = this.deps.records.ptysById.get(ptyId)
    return !!pty?.connected && pty.incarnationId === incarnation
  }

  forgetRestoredPaneStart(ptyId: string): void {
    this.starter?.forget(ptyId)
  }

  notePtyEndedOnItsOwn(pty: RuntimePtyWorktreeRecord): void {
    this.paneStarter().noteEndedOnItsOwn(pty.ptyId)
    this.deps.agents.terminalActivity.noteEnded(pty)
  }

  private openPaneStarter(): PaneStarter {
    const { records, sessions, ptyHost } = this.deps
    const { paneStarts } = records
    const keyOf = ({ tabId, leafId }: RestoredPane): string => `${tabId}:${leafId}`
    return new PaneStarter({
      boundPtyId: (pane) => this.storedPaneBinding(pane),
      isRemoving: (pane) => sessions.isRemovingTabWorkspace(pane.worktreeId, pane.tabId),
      isLive: (ptyId) =>
        !ptyHost.isPtyStopRequested(ptyId) && records.ptysById.get(ptyId)?.connected === true,
      hasResumeRecord: (pane) =>
        paneStarts.startStatuses.peek(keyOf(pane))?.again !== undefined ||
        storedPaneResumeRecordIn(sessions.getWorkspaceSessionForWorktree(pane.worktreeId), pane),
      isHeld: (pane, bound) => paneStarts.isHeld(keyOf(pane), bound),
      isExited: (pane, bound) => paneStarts.isExited(keyOf(pane), bound),
      starting: (pane) => paneStarts.showRestored(keyOf(pane), 'starting'),
      failed: (pane, error, { automatic }) =>
        paneStarts.showRestored(keyOf(pane), { failed: error, automatic }),
      startEnded: (pane) => paneStarts.endStarting(keyOf(pane)),
      clearStatus: (pane) => paneStarts.showRestored(keyOf(pane), 'clear'),
      start: (pane, ...start) =>
        paneStarts.startStatuses.peek(keyOf(pane))?.again?.(pane.worktreeId) ??
        this.terminals.start(pane, ...start)
    })
  }
}
