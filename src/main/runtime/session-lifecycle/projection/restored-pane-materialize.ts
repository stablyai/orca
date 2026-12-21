// Restore terminal-less saved panes for pending-row activation and workspace wakes; main-owned layouts also handle triggers outside desktop restore.

import { holderOfTabList } from '../../session-tabs/person/person-workspace-target'
import type { OrcaRuntimeWithAgentSessionResumeOwnership as AgentSessionResume } from './agent-session-resume-ownership'
import type {
  MobileTerminalCommand,
  MobileTerminalResumeCommand
} from '../../terminal/launch/mobile-terminal-startup'
import { OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs } from './build-headless-mobile-session-browser-tabs'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { isSavedResumeRefused, markResumedRecordLive } from './sleep-record-pane-claim'
import { isWorktreeTerminalsSleepingError } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { mainHoldsSleptPane, workspaceWakePanes } from './slept-workspace-wake'
import { storedPaneBindingForTab, storedPaneResumeRecordIn } from './stored-pane-binding'
import { claimMovedPaneHistorySession } from './moved-pane-history-claim'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { RuntimeMobileSessionCreateTerminalResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { buildHeadlessMobileSessionTerminalTabs } from '../../terminal/surface/mobile-session-terminal-projection'
import {
  PaneStarter,
  type RestoredPane,
  type StartedPty,
  type RestoredPaneStartPlan,
  type RestoredPaneTrigger
} from '../../terminal/recovery/restored-pane-start'
import { isPublishedHeld, reopenHeldPanes } from '../../terminal/recovery/held-pane-reopen'
import { reopenNewerDaemonTerminals } from '../../../daemon/providers/routing/daemon-newer-protocol-hold'
import type { NewerDaemonReopenResult } from '../../../../shared/terminal/daemon/newer-daemon-hold'
import type { WorkspaceLayoutStream } from '../../terminal/surface/workspace-layout-stream'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'

export abstract class OrcaRuntimeWithRestoredPaneStart extends OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs {
  protected abstract resolveAgentLaunchRuntime(
    scope: TerminalWorkspaceLaunchScope,
    agent: TuiAgent | undefined
  ): AgentLaunchRuntime
  protected abstract resolvePaneOwnedResumeStartup(
    ...args: Parameters<AgentSessionResume['resolvePaneOwnedResumeStartup']>
  ): ReturnType<AgentSessionResume['resolvePaneOwnedResumeStartup']>
  protected abstract commitWorkspaceSessionEdit(
    ...args: Parameters<AgentSessionResume['commitWorkspaceSessionEdit']>
  ): ReturnType<AgentSessionResume['commitWorkspaceSessionEdit']>

  abstract subscribeWorkspaceLayouts(
    listener: Parameters<WorkspaceLayoutStream['subscribe']>[0]
  ): ReturnType<WorkspaceLayoutStream['subscribe']>

  private restoredPanes: PaneStarter | null = null

  /** Publishes the pane's start status (layout-owner build): starting, clear, or failed with its reason. */
  protected abstract showRestoredPaneStart(
    paneKey: string,
    start: 'starting' | 'clear' | { failed: unknown }
  ): void

  /** Drops a `starting` status no bind or failure replaced (layout-owner build). */
  protected abstract endRestoredPaneStarting(paneKey: string): void

  /** Whether the pane is held on `boundPtyId` (layout-owner build). */
  protected abstract isRestoredPaneHeld(paneKey: string, boundPtyId: string | undefined): boolean
  protected abstract isRestoredPaneExited(paneKey: string, boundPtyId: string | undefined): boolean

  /** Start once if no terminal exists; all workspace wakes and non-window restore triggers use this in main-owned layouts. Null if main no longer holds the pane. */
  ensureRestoredPaneStarted(
    pane: RestoredPane,
    trigger: RestoredPaneTrigger = {}
  ): Promise<StartedPty | null> {
    return this.paneStarter().ensureStarted(pane, trigger)
  }

  /** A window tab's first start, under the same per-pane gate as every other start of the pane. */
  protected startPaneWith<T>(
    pane: RestoredPane,
    run: () => Promise<T>,
    ptyIdOf: (result: T) => string | null | undefined
  ): Promise<T> | null {
    return this.paneStarter().startWith(pane, run, ptyIdOf)
  }

  /** What a view attaching to the pane finds once its in-flight start settled (layout-owner build). */
  protected async settledPaneStart(
    pane: RestoredPane
  ): Promise<{ ptyId: string | null | undefined; consumed: boolean }> {
    const starter = this.paneStarter()
    const paneKey = makePaneKey(pane.tabId, pane.leafId)
    await starter.settled(paneKey)
    const bound = this.storedPaneBinding(pane)
    return {
      ptyId: bound === null ? null : (starter.liveStart(paneKey) ?? bound),
      consumed: bound !== null && starter.isSpent(pane, bound)
    }
  }

  /** Every start of a main-owned pane goes through this one per-pane starter. */
  protected paneStarter(): PaneStarter {
    this.restoredPanes ??= new PaneStarter({
      boundPtyId: (target) => this.storedPaneBinding(target),
      isLive: (ptyId) => this.ptysById.get(ptyId)?.connected === true,
      hasResumeRecord: (target) =>
        storedPaneResumeRecordIn(this.getWorkspaceSessionForWorktree(target.worktreeId), target),
      isHeld: (target, bound) => this.isRestoredPaneHeld(`${target.tabId}:${target.leafId}`, bound),
      isExited: (target, bound) =>
        this.isRestoredPaneExited(`${target.tabId}:${target.leafId}`, bound),
      starting: (target) =>
        this.showRestoredPaneStart(`${target.tabId}:${target.leafId}`, 'starting'),
      failed: (target, error) =>
        this.showRestoredPaneStart(`${target.tabId}:${target.leafId}`, { failed: error }),
      startEnded: (target) => this.endRestoredPaneStarting(`${target.tabId}:${target.leafId}`),
      clearStatus: (target) =>
        this.showRestoredPaneStart(`${target.tabId}:${target.leafId}`, 'clear'),
      start: (...args) => this.startRestoredPaneTerminal(...args)
    })
    return this.restoredPanes
  }

  /** Starts a restored pane in place from main's layout, resuming its recorded agent. */
  protected async startRestoredPaneTerminal(
    target: RestoredPane,
    plan: RestoredPaneStartPlan,
    startTrigger: RestoredPaneTrigger
  ): Promise<StartedPty> {
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(target.worktreeId)
    // Read main's layout: relaunch clients may ask before graph sync, and projections are absent while a window is attached.
    const session = this.getWorkspaceSessionForWorktree(target.worktreeId)
    const tab = session
      ? buildHeadlessMobileSessionTerminalTabs(
          target.worktreeId,
          session.tabsByWorktree?.[target.worktreeId] ?? [],
          session,
          false,
          this.store?.getWorkspaceSession?.()
        ).find(
          (candidate) =>
            candidate.parentTabId === target.tabId && candidate.leafId === target.leafId
        )
      : undefined
    if (!tab) {
      throw new Error('tab_not_found')
    }
    const started = await this.materializePendingMobileSessionTerminal(target.worktreeId, tab, {
      ...startTrigger,
      sessionId: plan.sessionId,
      // Main's frames draw its pane; a reveal could reach the window after the user closed the tab.
      presentation: 'background' as const
    })
    // Use the registered start id; its durable bind may still be in flight, but delivery must already resolve its handle.
    if (!started.tab.ptyId || !this.ptysById.has(started.tab.ptyId)) {
      throw new Error('terminal_not_started')
    }
    return { id: started.tab.ptyId, startupCwdFallback: started.startupCwdFallback }
  }

  /** Resume slept agents in their own panes and await every start; tabs closed in the meantime start nothing. */
  async resumeSleptWorkspaceAgents(worktreeId: string): Promise<void> {
    const records = this.getWorkspaceSessionForWorktree(worktreeId)?.sleepingAgentSessionsByPaneKey
    const panes = workspaceWakePanes(records, worktreeId, (paneKey) =>
      this.mainHoldsSleptPane(worktreeId, paneKey)
    )
    const started = await Promise.allSettled(
      panes.map((pane) => this.ensureRestoredPaneStarted(pane))
    )
    for (const result of started) {
      if (result.status === 'rejected') {
        console.warn('[runtime] slept agent resume failed', result.reason)
      }
    }
  }

  /** The pane's stored terminal; undefined while unbound, null once main no longer holds it. */
  protected storedPaneBinding(pane: RestoredPane): string | null | undefined {
    return storedPaneBindingForTab(
      pane,
      (w, t) => this.getWorkspaceSessionHostIdsForTab(w, t),
      (hostId) => this.store?.getWorkspaceSession?.(hostId),
      (w) => this.getWorkspaceSessionForWorktree(w)
    )
  }

  protected mainHoldsSleptPane(worktreeId: string, paneKey: string): boolean {
    return mainHoldsSleptPane(this.sleptPaneLayout, worktreeId, paneKey)
  }

  private readonly sleptPaneLayout = {
    hostIdsForTab: (w: string, t: string) => this.getWorkspaceSessionHostIdsForTab(w, t),
    binding: (pane: RestoredPane) => this.storedPaneBinding(pane)
  }

  /** Main is stopping this terminal to restart its pane: its earlier start no longer stands. */
  forgetRestoredPaneStart(ptyId: string): void {
    this.restoredPanes?.forget(ptyId)
  }

  /** Whether main's layout binds the pane to this terminal now: a view's ack names its current one. */
  isRestoredPaneBoundTo(pane: RestoredPane, ptyId: string): boolean {
    return this.storedPaneBinding(pane) === ptyId
  }

  /** Layout-owner build: a paired desktop's Reopen of the panes main publishes held. */
  reopenHeldTerminalPanes(panes: readonly RestoredPane[]): Promise<NewerDaemonReopenResult> {
    // Why the published layout: its status is the one the desktop's banner showed.
    const { snapshot, unsubscribe } = this.subscribeWorkspaceLayouts(() => {})
    unsubscribe()
    const published = snapshot.map((entry) => entry.layout)
    return reopenHeldPanes(panes, {
      isHeld: (pane) => isPublishedHeld(published, pane),
      stopNewerDaemons: () => reopenNewerDaemonTerminals().then((result) => result.reopened),
      start: async (pane) => (await this.ensureRestoredPaneStarted(pane))?.id ?? null
    })
  }

  /** The user's Start on panes main held for a stopped WSL distro: each starts as the user's act. */
  async startWslHeldTerminalPanes(panes: readonly RestoredPane[]): Promise<{ started: boolean }> {
    const results = await Promise.allSettled(
      panes.map((pane) => this.ensureRestoredPaneStarted(pane, { wslUserAct: true }))
    )
    return { started: results.every((r) => r.status === 'fulfilled' && r.value) }
  }

  /** Starts a pending terminal row in its own pane, resuming the agent the host recorded there. */
  protected async materializePendingMobileSessionTerminal(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    trigger: RestoredPaneTrigger & { sessionId?: string; presentation?: 'background' }
  ): Promise<RuntimeMobileSessionCreateTerminalResult> {
    const { automatic = false, targetsHost = false, sessionId, wslUserAct, resumeHint } = trigger
    // Recover undelivered startup commands (#7587) or recorded agent sessions (#27147, #27777); live-session attach skips startup commands, preventing double launches.
    const resumeStartup = await this.resolvePaneOwnedResumeStartup(worktreeId, tab, resumeHint)
    // After a claimed-record resume starts, mark that record live.
    const paneKey = `${tab.parentTabId}:${tab.leafId}`
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    const resumedRecord =
      resumeStartup && 'resumeProviderSession' in resumeStartup
        ? session?.sleepingAgentSessionsByPaneKey?.[paneKey]
        : undefined
    let agentStartup: MobileTerminalCommand | MobileTerminalResumeCommand = resumeStartup ?? {}
    const resuming = resumeStartup && 'resumeClaim' in resumeStartup ? resumeStartup : null
    const resumeClaim = resuming?.resumeClaim ?? null
    const home = `id:${holderOfTabList(worktreeId).home}`
    const resolveLaunchScope = () =>
      this.resolveTerminalWorkspaceLaunchScope(home, undefined, { wslUserAct })
    const savedTab = session?.tabsByWorktree?.[worktreeId]?.find((t) => t.id === tab.parentTabId)
    const agent = savedTab?.launchAgentUnmanaged ? undefined : tab.launchAgent
    if (resumeStartup === undefined && agent) {
      let workspace
      try {
        workspace = await resolveLaunchScope()
        agentStartup = await this.resolveMobileSessionTerminalCommand(workspace, { agent })
      } catch {
        // Disabled/unresolvable agents fall back to a tappable shell; runtime repair errors still refuse rather than hide failure under an agent icon.
        if (workspace) {
          this.resolveAgentLaunchRuntime(workspace, agent)
        }
      }
    }
    const hostId = this.getWorkspaceSessionHostIdForWorktree(worktreeId)
    let dispatched = false
    let resumedSessionId: string | null = null
    try {
      const claim = await claimMovedPaneHistorySession({
        worktreeId,
        tab,
        session,
        resolveLaunchScope,
        commitSessionEdit: (e) => this.commitWorkspaceSessionEdit(hostId, e),
        store: this.store,
        storedSessionId: sessionId
      })
      const created = await this.createRuntimeOwnedMobileSessionTerminal(
        worktreeId,
        targetsHost,
        undefined,
        {
          identity: { tabId: tab.parentTabId, leafId: tab.leafId, sessionId: claim.sessionId },
          cwd: tab.startupCwd,
          command: agentStartup.command,
          env: agentStartup.env,
          startupCommandDelivery: agentStartup.startupCommandDelivery,
          launchConfig: agentStartup.launchConfig,
          ...(trigger.launchToken ? { launchToken: trigger.launchToken } : {}),
          ...(trigger.presentation ? { presentation: trigger.presentation } : {}),
          launchAgent: agentStartup.launchAgent ?? agent,
          // Restore admission must authorize resumes too.
          ...('resumeProviderSession' in agentStartup
            ? {
                resumeProviderSession: agentStartup.resumeProviderSession,
                resumeOrigin: 'saved' as const,
                spawnIntent: automatic ? 'automatic-restore' : 'user-resume'
              }
            : {}),
          launchRuntime: agentStartup.launchRuntime,
          targetGroupId: trigger.targetGroupId,
          ...(wslUserAct ? { wslUserAct } : {}),
          onPtySpawnDispatched: () => {
            dispatched = true
          },
          ...(resumeClaim
            ? {
                onPtyCreated: (ptyId: string, result: RuntimeTerminalCreate) => {
                  if (isSavedResumeRefused(result, resumeStartup)) {
                    resumeClaim.settleFailure(false)
                  } else {
                    resumeClaim.bind(ptyId)
                    resumedSessionId = resuming?.resumeProviderSession.id ?? null
                  }
                }
              }
            : {}),
          ...(automatic ? { refuseSleptWorktree: true } : {}),
          ...(!targetsHost ? { surfaceOwner: false as const } : {}),
          reopensPane: true,
          // Only resumes from this pane's record show the window banner.
          ...(resumedRecord ? { resumesSleepingRecord: true as const } : {})
        }
      )
      // A worker held across this pane's restart comes back only in the conversation this start resumed.
      this.terminalWorkerRestartResume.releaseReplacedPane(paneKey, resumedSessionId)
      if (created.tab.ptyId) {
        await claim.persistSiblingRestoreBindings()
        if (resumedRecord) {
          void markResumedRecordLive(
            (e) => this.commitWorkspaceSessionEdit(hostId, e),
            paneKey,
            resumedRecord
          ).catch((err: unknown) =>
            console.warn('[layout] could not mark a resumed pane live', err)
          )
        }
      }
      return created
    } catch (err) {
      resumeClaim?.settleFailure(dispatched, err)
      if (
        !(automatic && isWorktreeTerminalsSleepingError(err)) &&
        sessionId &&
        parseAppSshPtyId(sessionId)
      ) {
        // Expired SSH reattach clears durable bindings before this headless snapshot necessarily drops the old id.
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, { force: true })
      }
      throw err
    }
  }
}
