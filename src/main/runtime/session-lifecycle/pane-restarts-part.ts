import { normalizeAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { WINDOWS_CODEX_RESTART_REFUSALS } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { makePaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import { executionHostOfPartition } from '#shared/workspace-session/teammate-homes-session-partition'
import { refusesPaneResume } from '../../agent-hooks/server/panes/pane-agent-identity'
import { isCodexHistorySharedAcrossAccounts } from '../../codex-accounts/runtime-home/routing/codex-history-sharing'
import { isWslMoveLayoutCommandRefused } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-layout-refusal'
import { hostSelectionId } from '../../providers/accounts/host-account-mutation-queue'
import { readCodexRestartOwner } from '../../pty/host-env/codex-restart-runtime'
import {
  CODEX_WINDOWS_RESTART_KEPT_RUNNING,
  CODEX_WINDOWS_RESTART_UNAVAILABLE
} from '../../pty/host-env/codex-resume'
import { track } from '../../telemetry/client'
import { isLocalLivePty } from '../terminal/identity/terminal-pane-account-match'
import { SPLIT_PANE_START_TIMEOUT_MS } from '../terminal/launch/terminal-split-wait-timeout'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import { paneStartKey, type RestoredPane } from '../terminal/recovery/restored-pane-start'
import { InPlacePaneRestarts } from './in-place-pane-restarts'
import type { PaneRestarts, PaneRestartsDeps } from './pane-restarts-contract'
import { readAgentPaneForeground } from './projection/agent-pane-foreground-read'
import { PaneRestartAdmission } from './projection/pane-restart-admission'
import type { AgentPaneRestartResult } from './projection/restart-agent-pane-types'
import { RestartedPaneRows } from './projection/restarted-pane-rows'
import type { AgentPaneRestarts, RunningAgentPanes } from './projection/running-agent-panes'
import { ReplacedPaneStops } from './replaced-pane-stops'

export class PaneRestartsPart implements PaneRestarts {
  readonly paneRestartAdmission: PaneRestartAdmission
  readonly runningAgentPanes: RunningAgentPanes
  readonly agentPaneRestarts: AgentPaneRestarts

  private readonly inPlaceRestarts: InPlacePaneRestarts
  private readonly replacedPaneStops: ReplacedPaneStops
  private readonly inFlightCodex = new Map<string, Promise<LayoutApplyReply | null>>()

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
    this.replacedPaneStops = new ReplacedPaneStops(deps)
  }

  /** Restarts a pane's agent conversation in a new terminal in the same tab and leaf. */
  restartAgentPaneInPlace(
    ...args: Parameters<PaneRestarts['restartAgentPaneInPlace']>
  ): Promise<AgentPaneRestartResult> {
    const pty = args[1].agent === 'codex' ? this.deps.records.ptysById.get(args[0]) : undefined
    const paneKey = pty ? this.deps.records.paneOfPty(pty).paneKey : null
    const leafId = paneKey ? parsePaneKey(paneKey)?.leafId : null
    const key = pty && leafId ? paneStartKey({ worktreeId: pty.worktreeId, leafId }) : null
    const run = this.inPlaceRestarts.restart(...args)
    if (!key || this.inFlightCodex.has(key)) {
      return run
    }
    const reply = run.then((r): LayoutApplyReply => ({
      ok: true,
      result: r.ok ? { ptyId: r.ptyId } : {}
    }))
    this.inFlightCodex.set(key, reply)
    return run.finally(() => {
      if (this.inFlightCodex.get(key) === reply) {
        this.inFlightCodex.delete(key)
      }
    })
  }

  /** Native Windows Codex Restart with shared history moves accounts through in-place lock checks. */
  restartWindowsCodexPane(
    command: Extract<WindowLayoutCommand, { type: 'restartPane' }>
  ): Promise<LayoutApplyReply | null> {
    const { host, sessions, restoredPanes, records, ptyHost, agents } = this.deps
    const store = host.store
    const pane = parsePaneKey(command.paneKey)
    const tabId = 'tabId' in command ? command.tabId : null
    if (!store || !pane || pane.tabId !== tabId || isWslMoveLayoutCommandRefused(command, store)) {
      return Promise.resolve(null)
    }
    const [hostId] = sessions.sessionHostIdsOfTab(command.workspace, tabId)
    if (
      !hostId ||
      executionHostOfPartition(hostId) !== LOCAL_EXECUTION_HOST_ID ||
      !isCodexHistorySharedAcrossAccounts(store.getSettings())
    ) {
      return Promise.resolve(null)
    }
    const paneRef = { worktreeId: command.workspace, tabId: pane.tabId, leafId: pane.leafId }
    const key = paneStartKey(paneRef)
    const inFlight = this.inFlightCodex.get(key)
    if (inFlight) {
      return inFlight
    }
    const ptyId = restoredPanes.storedPaneBinding(paneRef)
    const pty = ptyId ? records.ptysById.get(ptyId) : undefined
    if (
      !ptyId ||
      !isLocalLivePty(pty) ||
      isRemoteRuntimePtyId(ptyId) ||
      pty.worktreeId !== command.workspace ||
      records.paneOfPty(pty).paneKey !== command.paneKey ||
      ptyHost.isPtyStopRequested(ptyId)
    ) {
      return Promise.resolve(null)
    }
    const identity = agents.readPaneAgentIdentity(
      command.paneKey,
      this.runningAgentPanes.savedSessionOf(pty, command.paneKey)
    )
    const providerSession =
      identity && !refusesPaneResume(identity) && identity.status.agentType === 'codex'
        ? normalizeAgentProviderSession(identity.status.providerSession)
        : null
    if (!providerSession) {
      return Promise.resolve(null)
    }
    const incarnation = pty.incarnationId
    const run = (async (): Promise<LayoutApplyReply | null> => {
      this.paneRestartAdmission.restarting.add(key)
      let owner: Awaited<ReturnType<typeof readCodexRestartOwner>>
      try {
        owner = await readCodexRestartOwner(ptyId)
      } finally {
        this.paneRestartAdmission.restarting.delete(key)
      }
      if (
        owner.wsl ||
        owner.record?.selectionKey.startsWith('wsl:') ||
        (owner.record && owner.record.accountId === hostSelectionId('codex', store.getSettings()))
      ) {
        return null
      }
      const result = await this.restartAgentPaneInPlace(ptyId, {
        agent: 'codex',
        providerSession,
        useSelectedAccount: true,
        reportAccountPrepFailure: true
      })
      if (result.ok) {
        track('windows_codex_restart_result', {
          result: result.keptOldAccount ? 'kept_old_account' : 'moved'
        })
        return { ok: true, result: { ptyId: result.ptyId } }
      }
      track('windows_codex_restart_result', {
        result: WINDOWS_CODEX_RESTART_REFUSALS.find((c) => c === result.reason) ?? 'other'
      })
      const kept =
        restoredPanes.ptyStillLive(ptyId, incarnation) &&
        restoredPanes.isRestoredPaneBoundTo(paneRef, ptyId)
      return {
        ok: false,
        code: kept ? CODEX_WINDOWS_RESTART_KEPT_RUNNING : CODEX_WINDOWS_RESTART_UNAVAILABLE
      }
    })().finally(() => {
      if (this.inFlightCodex.get(key) === run) {
        this.inFlightCodex.delete(key)
      }
    })
    this.inFlightCodex.set(key, run)
    return run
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
    return this.replacedPaneStops.mark(command, ptyId)
  }

  replacedPaneStopOf(command: WindowLayoutCommand): ReturnType<PaneRestarts['replacedPaneStopOf']> {
    return this.replacedPaneStops.get(command)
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
