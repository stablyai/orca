import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RestoredPane,
  RestoredPaneStartPlan,
  RestoredPaneTrigger,
  StartedPty
} from '../terminal/recovery/restored-pane-start'
import { startPaneBehindLaunch } from '../terminal/recovery/start-pane-behind-launch'
import { buildHeadlessMobileSessionTerminalTabs } from '../terminal/surface/mobile-session-terminal-projection'
import { startPendingTerminal } from './pending-terminal-start'
import type { RestoredPanesDeps } from './restored-panes-contract'

/** Starts restored panes' terminals in place from main's layout, resuming the agents recorded there. */
export class RestoredPaneTerminals {
  constructor(
    private readonly deps: RestoredPanesDeps,
    private readonly wasReplaced: (ptyId: string) => boolean
  ) {}

  start(
    pane: RestoredPane,
    plan: RestoredPaneStartPlan,
    trigger: RestoredPaneTrigger
  ): Promise<StartedPty> {
    return startPaneBehindLaunch(this.deps, pane, trigger, () =>
      this.materialize(pane, plan, trigger)
    )
  }

  private async materialize(
    pane: RestoredPane,
    plan: RestoredPaneStartPlan,
    trigger: RestoredPaneTrigger
  ): Promise<StartedPty> {
    this.deps.tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(pane.worktreeId)
    const tab = this.savedTab(pane)
    if (!tab) {
      throw new Error('tab_not_found')
    }
    const { tab: started, startupCwdFallback } = await startPendingTerminal(
      this.deps,
      pane.worktreeId,
      tab,
      {
        ...trigger,
        sessionId: plan.sessionId,
        wasReplaced: this.wasReplaced,
        // Main's frames draw its pane; a reveal could reach the window after the user closed the tab.
        presentation: 'background' as const
      }
    )
    // Use the registered start id; its durable bind may still be in flight, but delivery must already resolve its handle.
    if (!started.ptyId || !this.deps.records.ptysById.has(started.ptyId)) {
      throw new Error('terminal_not_started')
    }
    return { id: started.ptyId, startupCwdFallback }
  }

  /** From main's layout: relaunch clients may ask before graph sync, and projections are absent while a window is attached. */
  private savedTab(pane: RestoredPane): RuntimeMobileSessionTerminalTab | undefined {
    const { host, sessions } = this.deps
    const session = sessions.getWorkspaceSessionForWorktree(pane.worktreeId)
    if (!session) {
      return undefined
    }
    return buildHeadlessMobileSessionTerminalTabs(
      pane.worktreeId,
      session.tabsByWorktree?.[pane.worktreeId] ?? [],
      session,
      false,
      host.store?.getWorkspaceSession()
    ).find((tab) => tab.parentTabId === pane.tabId && tab.leafId === pane.leafId)
  }
}
