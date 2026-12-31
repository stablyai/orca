import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { normalizeAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { CODEX_RESTART_RESULTS } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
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
import { currentWindowWriteAttribution } from '../../observability/window-write-attribution'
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
import { AgentSuspensions } from './chat-agent-watchdog/agent-suspension-runtime'
import type { StopMoment } from './chat-agent-watchdog/agent-process-start-order'
import { ChatAgentWatchdogHost } from './chat-agent-watchdog/chat-agent-watchdog-runtime'
import { PaneAgentClientRestarts } from './projection/pane-agent-restart-for-client'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import type { AgentProcessIdentity } from '#shared/agent-status/process/agent-process-presence'
import type { RuntimeTerminalAgentStatus } from '#shared/terminal/runtime/runtime-terminal-contracts'

export class PaneRestartsPart implements PaneRestarts {
  readonly paneRestartAdmission: PaneRestartAdmission
  readonly runningAgentPanes: RunningAgentPanes
  readonly agentPaneRestarts: AgentPaneRestarts

  private readonly inPlaceRestarts: InPlacePaneRestarts
  /** Which local agent terminals hold a stopped (Ctrl+Z) agent. */
  readonly agentSuspensions: AgentSuspensions

  private readonly replacedPaneStops: ReplacedPaneStops
  private readonly clientRestarts: PaneAgentClientRestarts
  private readonly chatAgents: ChatAgentWatchdogHost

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
    const { records, agents, sessions } = deps
    const restart: PaneRestarts['restartAgentPaneInPlace'] = (...args) =>
      this.restartAgentPaneInPlace(...args)
    this.agentSuspensions = new AgentSuspensions({
      ...deps,
      onResumed: (ptyId) => this.chatAgents.onSuspendedAgentResumed(ptyId),
      onExited: (ptyId) => this.chatAgents.onSuspendedAgentExited(ptyId)
    })
    this.clientRestarts = new PaneAgentClientRestarts({
      getLivePty: (handle) => records.getLivePtyForHandle(handle)?.pty,
      paneKeyOf: (pty) => records.paneOfPty(pty).paneKey,
      statusRowsOf: (paneKey) => agents.getAgentStatusRowsForPane(paneKey),
      savedSessionOf: (worktreeId, paneKey) =>
        sessions.getWorkspaceSessionForWorktree(worktreeId)?.sleepingAgentSessionsByPaneKey?.[
          paneKey
        ],
      restart,
      isSuspended: (ptyId) => this.agentSuspensions.isSuspended(ptyId)
    })
    this.chatAgents = new ChatAgentWatchdogHost({
      ...deps,
      suspensions: this.agentSuspensions,
      restart,
      restartSession: (...args) => this.clientRestarts.restartSession(...args)
    })
  }

  restartPaneAgentOnHost(
    ...args: Parameters<PaneRestarts['restartPaneAgentOnHost']>
  ): ReturnType<PaneRestarts['restartPaneAgentOnHost']> {
    return this.clientRestarts.restartOnHost(...args)
  }

  startChatAgentWatchdog(): void {
    this.chatAgents.start()
  }

  notePtyWorkspaceAssigned(pty: RuntimePtyWorktreeRecord): void {
    this.chatAgents.notePtyWorkspaceAssigned(pty)
  }

  noteAgentLaunchRetiring(ptyId: string): void {
    this.agentSuspensions.noteLaunchRetiring(ptyId)
  }

  shellFinishMarkMoment(exitCode: number | null): StopMoment {
    return this.agentSuspensions.finishMarkMoment(exitCode)
  }

  noteShellCommandStarted(ptyId: string): void {
    this.agentSuspensions.noteShellCommandStarted(ptyId)
  }

  noteShellCommandFinished(ptyId: string, exitCode: number | null, markedAt: StopMoment): void {
    this.agentSuspensions.noteShellCommandFinished(ptyId, exitCode, markedAt)
    this.chatAgents.noteShellCommandFinished(ptyId, exitCode)
  }

  beginAgentExit(paneKey: string, endedProcess?: AgentProcessIdentity): () => void {
    const endedSession = this.agentSuspensions.paneConversation(paneKey)
    return () => this.agentSuspensions.observeAgentExit(paneKey, endedSession, endedProcess)
  }

  forgetPtyAgentSuspension(ptyId: string): void {
    this.agentSuspensions.forgetPty(ptyId)
  }

  async withChatAgentFacts(
    handle: string,
    status: RuntimeTerminalAgentStatus
  ): Promise<RuntimeTerminalAgentStatus> {
    const suspended = await this.agentSuspensions.isHandleSuspended(handle)
    const chatAgent = await this.chatAgents.chatAgentStateForHandle(handle)
    return {
      ...status,
      ...(suspended ? { suspended: true } : {}),
      ...(chatAgent ? { chatAgent } : {})
    }
  }

  chatAgentStateForPaneKey(paneKey: string): ReturnType<PaneRestarts['chatAgentStateForPaneKey']> {
    return this.chatAgents.chatAgentStateForPaneKey(paneKey)
  }

  chatAgentStateForHandle(handle: string): ReturnType<PaneRestarts['chatAgentStateForHandle']> {
    return this.chatAgents.chatAgentStateForHandle(handle)
  }

  chatAgentSavedHistory(
    ...args: Parameters<PaneRestarts['chatAgentSavedHistory']>
  ): ReturnType<PaneRestarts['chatAgentSavedHistory']> {
    return this.chatAgents.chatAgentSavedHistory(...args)
  }

  chatAgentResumeRecord(handle: string): ReturnType<PaneRestarts['chatAgentResumeRecord']> {
    return this.chatAgents.chatAgentResumeRecord(handle)
  }

  chatSendRefusal(
    ...args: Parameters<PaneRestarts['chatSendRefusal']>
  ): ReturnType<PaneRestarts['chatSendRefusal']> {
    return this.chatAgents.chatSendRefusal(...args)
  }

  cancelChatAgentAutoRestart(
    ...args: Parameters<PaneRestarts['cancelChatAgentAutoRestart']>
  ): ReturnType<PaneRestarts['cancelChatAgentAutoRestart']> {
    return this.chatAgents.cancelChatAgentAutoRestart(...args)
  }

  cancelChatAgentAutoRestartForPaneKey(
    ...args: Parameters<PaneRestarts['cancelChatAgentAutoRestartForPaneKey']>
  ): ReturnType<PaneRestarts['cancelChatAgentAutoRestartForPaneKey']> {
    return this.chatAgents.cancelChatAgentAutoRestartForPaneKey(...args)
  }

  /** Restarts a pane's agent conversation in a new terminal in the same tab and leaf. */
  async restartAgentPaneInPlace(
    ...[ptyId, session, ...checks]: Parameters<PaneRestarts['restartAgentPaneInPlace']>
  ): Promise<AgentPaneRestartResult> {
    const inspected = this.paneRestartAdmission.inspect(ptyId, !!session.manualMove)
    if (!inspected.ok) {
      return inspected
    }
    const joinable = session.agent === 'codex' && isLocalLivePty(inspected.pty)
    return this.paneRestartAdmission.reserve(inspected.key, joinable ? inspected.pty : null, () =>
      this.inPlaceRestarts.restart(inspected, session, ...checks)
    )
  }

  /** A local Codex account change needs a confirmed exit before the replacement can start. */
  async restartCodexPane(
    command: Extract<WindowLayoutCommand, { type: 'restartPane' }>
  ): Promise<LayoutApplyReply | null> {
    const { host, sessions, restoredPanes, records, ptyHost, agents } = this.deps
    const store = host.requireStore()
    const pane = parsePaneKey(command.paneKey)
    const tabId = 'tabId' in command ? command.tabId : null
    if (!pane || pane.tabId !== tabId || isWslMoveLayoutCommandRefused(command, store)) {
      return null
    }
    const [hostId] = sessions.sessionHostIdsOfTab(command.workspace, tabId)
    const sharing = () => isCodexHistorySharedAcrossAccounts(store.getSettings())
    if (!hostId || executionHostOfPartition(hostId) !== LOCAL_EXECUTION_HOST_ID) {
      return null
    }
    const ref = { worktreeId: command.workspace, ...pane }
    const key = paneStartKey(ref)
    const admission = this.paneRestartAdmission
    const pending = admission.restarting.get(key)
    const pty = pending?.pty ?? records.ptysById.get(restoredPanes.storedPaneBinding(ref) ?? '')
    if (!pty || pending === null) {
      return null
    }
    const { ptyId, incarnationId } = pty
    // Only a window's restarts pass the picker; paired clients and callers without a window do not.
    const promptEditorChecked = currentWindowWriteAttribution() ? true : undefined
    const start = () => {
      const { paneKey } = command
      if (
        !sharing() ||
        !isLocalLivePty(pty) ||
        isRemoteRuntimePtyId(ptyId) ||
        pty.worktreeId !== command.workspace ||
        records.paneOfPty(pty).paneKey !== paneKey ||
        ptyHost.isPtyStopRequested(ptyId)
      ) {
        return null
      }
      const readCodexSession = () => {
        const saved = this.runningAgentPanes.savedSessionOf(pty, paneKey)
        const identity = agents.readPaneAgentIdentity(paneKey, saved)
        return identity && !refusesPaneResume(identity) && identity.status.agentType === 'codex'
          ? normalizeAgentProviderSession(identity.status.providerSession)
          : null
      }
      const providerSession = readCodexSession()
      if (!providerSession) {
        return null
      }
      const selected = () => hostSelectionId('codex', store.getSettings())
      const account = selected()
      const inspected = admission.inspect(ptyId, false)
      return admission.reserve(key, pty, async () => {
        const owner = await withTimeout(readCodexRestartOwner(ptyId), 5000, null)
        if (!owner) {
          return { ok: false, reason: 'account_preparation_failed' } as const
        }
        const { record, wsl } = owner
        if (wsl || record?.selectionKey.startsWith('wsl:') || record?.accountId === account) {
          return null
        }
        if (!inspected.ok) {
          return inspected
        }
        const beforeStop = () =>
          (selected() === account ||
            (process.platform !== 'win32' &&
              isAutomaticSwitchingOn(store.getSettings(), 'codex'))) &&
          owner.isCurrent() &&
          sharing() &&
          readCodexSession()?.id === providerSession.id
        const session = {
          agent: 'codex',
          providerSession,
          pinDestination: true,
          promptEditorChecked
        } as const
        return this.inPlaceRestarts.restart(inspected, session, undefined, beforeStop)
      })
    }
    const running = pending?.result ?? start()
    const result = await running
    if (!result) {
      return null
    }
    if (!pending) {
      const outcome = result.ok
        ? result.keptOldAccount
          ? 'kept_old_account'
          : result.withoutScreen
            ? 'moved_without_screen'
            : 'moved'
        : result.reason
      track('codex_restart_result', {
        result: CODEX_RESTART_RESULTS.find((code) => code === outcome) ?? 'other'
      })
    }
    if (result.ok) {
      const { ptyId, keptOldAccount } = result
      return { ok: true, result: { ptyId, keptOldAccount } }
    }
    const kept =
      restoredPanes.ptyStillLive(ptyId, incarnationId) &&
      !ptyHost.isPtyStopRequested(ptyId) &&
      restoredPanes.isRestoredPaneBoundTo(ref, ptyId)
    return {
      ok: false,
      code: kept ? CODEX_WINDOWS_RESTART_KEPT_RUNNING : CODEX_WINDOWS_RESTART_UNAVAILABLE
    }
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
  const { host, records, ptyHost, sessions, views, launches, resume, agents } = deps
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
    getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    getAgentStatusRowsForPane: (paneKey) => agents.getAgentStatusRowsForPane(paneKey)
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
    get restartRead() {
      return ptyHost.ptyController?.confirmForegroundProcess ? ('retry' as const) : undefined
    },
    readForeground: (ptyId, agent, move) =>
      readAgentPaneForeground(ptyHost.ptyController, ptyId, agent, move)
  }
}
