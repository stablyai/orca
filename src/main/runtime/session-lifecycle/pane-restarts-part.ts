import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RuntimeApi } from '../parts/part-api'
import { SPLIT_PANE_START_TIMEOUT_MS } from '../terminal/launch/terminal-split-wait-timeout'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { RestoredPane } from '../terminal/recovery/restored-pane-start'
import { InPlacePaneRestarts } from './in-place-pane-restarts'
import type { PANE_RESTARTS_API, PaneRestarts, PaneRestartsDeps } from './pane-restarts-contract'
import { readAgentPaneForeground } from './projection/agent-pane-foreground-read'
import { PaneRestartAdmission } from './projection/pane-restart-admission'
import type { AgentPaneRestartResult } from './projection/restart-agent-pane-types'
import { RestartedPaneRows } from './projection/restarted-pane-rows'
import type { AgentPaneRestarts, RunningAgentPanes } from './projection/running-agent-panes'
import { ReplacedPaneStops } from './replaced-pane-stops'

export class PaneRestartsPart implements PaneRestarts, RuntimeApi<typeof PANE_RESTARTS_API> {
  readonly paneRestartAdmission: PaneRestartAdmission
  readonly runningAgentPanes: RunningAgentPanes
  readonly agentPaneRestarts: AgentPaneRestarts

  private readonly inPlaceRestarts: InPlacePaneRestarts
  private readonly replacedPaneStopState: ReplacedPaneStops

  constructor(private readonly deps: PaneRestartsDeps) {
    this.paneRestartAdmission = createRestartAdmission(deps)
    this.runningAgentPanes = createRunningAgentPanes(deps)
    this.agentPaneRestarts = {
      refusalBeforeStop: (pty) => this.paneRestartAdmission.refusalBeforeStop(pty),
      restart: (...args) => this.restartAgentPaneInPlace(...args),
      readUnsentText: (ptyId) => deps.input.readUnsentText(ptyId),
      composerHoldsUnsentText: (ptyId) => deps.input.composerHoldsUnsentText(ptyId)
    }
    this.inPlaceRestarts = new InPlacePaneRestarts(
      deps,
      this.paneRestartAdmission,
      createRestartedPaneRows(deps)
    )
    this.replacedPaneStopState = new ReplacedPaneStops(deps)
  }

  /** Restarts a pane's agent conversation in a new terminal in the same tab and leaf. */
  restartAgentPaneInPlace(
    ...args: Parameters<PaneRestarts['restartAgentPaneInPlace']>
  ): Promise<AgentPaneRestartResult> {
    return this.inPlaceRestarts.restart(...args)
  }

  manualPaneRestartRefusal(
    ...pane: Parameters<PaneRestartAdmission['manualRefusal']>
  ): Promise<string | null> {
    return this.paneRestartAdmission.manualRefusal(...pane)
  }

  /** The user's Start on panes main held for a stopped WSL distro: each starts as the user's act. */
  async startWslHeldTerminalPanes(panes: readonly RestoredPane[]): Promise<{ started: boolean }> {
    const results = await Promise.allSettled(
      panes.map((pane) =>
        this.deps.restoredPanes.ensureRestoredPaneStarted(pane, { wslUserAct: true })
      )
    )
    return { started: results.every((r) => r.status === 'fulfilled' && r.value) }
  }

  /** A view may have read the old ID before the stop. */
  pendingPaneReplacement(worktreeId: string, paneKey: string, ptyId: string) {
    return this.deps.restoredPanes.openedPaneStarter?.pendingReplacement(worktreeId, paneKey, ptyId)
  }

  isPaneReplacing(worktreeId: string, tabId: string, leafId: string): boolean {
    const starter = this.deps.restoredPanes.paneStarter()
    return !!starter.replacement(worktreeId, makePaneKey(tabId, leafId))
  }

  pendingPaneMove(
    worktreeId: string,
    tabId: string,
    leafId: string,
    ptyId: string | null
  ): Promise<string | null> | undefined {
    const { restoredPanes, ptyHost, resume, recovery } = this.deps
    const paneKey = makePaneKey(tabId, leafId)
    const starter = restoredPanes.paneStarter()
    const owner = starter.replacement(worktreeId, paneKey)
    if (!owner) {
      return undefined
    }
    return withTimeout(owner.result, SPLIT_PANE_START_TIMEOUT_MS, null).then((pty) => {
      if (
        !pty ||
        (ptyId && ptyId !== owner.replaces && ptyId !== pty.id) ||
        ptyHost.isPtyStopRequested(pty.id) ||
        starter.replacement(worktreeId, paneKey) ||
        recovery().terminalWorkerRestartResume.holdsPane(paneKey) ||
        resume.agentSessionResumeClaims.holdsPty(pty.id)
      ) {
        return null
      }
      return pty.id
    })
  }

  markReplacedPaneStop(command: WindowLayoutCommand, ptyId: string): (stopped: boolean) => void {
    return this.replacedPaneStopState.mark(command, ptyId)
  }

  replacedPaneStopOf(command: WindowLayoutCommand): ReturnType<PaneRestarts['replacedPaneStopOf']> {
    return this.replacedPaneStopState.get(command)
  }

  movePaneLaunchFacts(from: string, to: string, ptyId: string | null): void {
    this.deps.records.paneStarts.moveLaunchFacts(from, to, ptyId)
  }
}

function createRestartAdmission(deps: PaneRestartsDeps): PaneRestartAdmission {
  const { host, records, ptyHost, sessions, views, launches, resume } = deps
  return new PaneRestartAdmission({
    terminals: {
      get: (ptyId) => records.ptysById.get(ptyId),
      paneOf: (pty) => records.paneOfPty(pty)
    },
    viewSubscribers: views.terminalViewSubscribers,
    resumeClaims: resume.agentSessionResumeClaims,
    sessionHolders: resume.providerSessionHolders,
    commands: launches.paneRestartCommands,
    getStore: () => host.store,
    getPtyController: () => ptyHost.ptyController,
    getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId)
  })
}

function createRestartedPaneRows(deps: PaneRestartsDeps): RestartedPaneRows {
  const { tabs, restoredPanes, resume } = deps
  return new RestartedPaneRows({
    snapshots: tabs.mobileSessionTabsByWorktree,
    storeSnapshot: (worktreeId, snapshot) => tabs.storeMobileSessionSnapshot(worktreeId, snapshot),
    scheduleTabsChanged: (worktreeId) => tabs.sessionTabsPublication.schedule(worktreeId),
    storedBindingOf: (pane) => restoredPanes.storedPaneBinding(pane),
    persistResumeRecord: (...record) => resume.sleepResumeRecords.persist(...record)
  })
}

function createRunningAgentPanes(deps: PaneRestartsDeps): RunningAgentPanes {
  const { orchestration, records, ptyHost, sessions, agents } = deps
  return {
    ptys: records.ptysById,
    paneKeyOf: (pty) => records.paneOfPty(pty).paneKey,
    statusRowsOf: (paneKey) => agents.getAgentStatusRowsForPane(paneKey),
    savedSessionOf: (pty, paneKey) =>
      sessions.getWorkspaceSessionForWorktree(pty.worktreeId)?.sleepingAgentSessionsByPaneKey?.[
        paneKey
      ],
    isAgentTeamsLead: (ptyId) => {
      const handle = records.handleByPtyId.get(ptyId)
      return handle !== undefined && orchestration.claudeAgentTeams.holdsHandle(handle)
    },
    foregroundName: (ptyId) => ptyHost.ptyController?.getForegroundProcess(ptyId).catch(() => null),
    readForeground: (ptyId, agent) => readAgentPaneForeground(ptyHost.ptyController, ptyId, agent)
  }
}
