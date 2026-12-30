import { settlePaneShellForeground } from './pane-agent-shell-lifecycle'
import { agentTypeToIconAgent } from '../../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import { dismissRetainedProgramResult } from '@/lib/program-status/result-retention'
import { isRetainedProgramResult } from '../../../../../../shared/program-status/program-status-row'
import { useAppStore } from '@/store/index'
import {
  isLocalNativeWindowsConpty,
  resolveWindowsShellOverride
} from '@/lib/pane-manager/terminal-protocol/windows-pty-compatibility'
import { createTerminalCommandLifecycle } from '../../emulation/commands/terminal-command-lifecycle'
import { createPaneForegroundAgentTracker } from './foreground-process/pane-foreground-agent-tracker'
import { isRemoteExecutionHostPtyId } from '../../../../../../shared/execution-host/remote-execution-host-pty-id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { dispatchTerminalCommandFinishedEvent } from '@/lib/terminal/output/terminal-command-finished-event'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../../../../../shared/agent-launch/catalog/tui-agent-config'

import {
  paneShouldAnswerOscColorQueries,
  resolvePaneLaunchAgentCandidate,
  type PaneLaunchAgentPaneSlice
} from './pane-launch-agent-candidate'
import type { PaneAgentIdentitySession } from './pane-agent-identity-session'
import { clearStaleAgentTabTitleOnConfirmedShell } from './confirmed-shell-agent-title'
import { isSuspendedAgentExitCode } from '#shared/native-chat/agent-presence/native-chat-agent-presence'
import {
  agentUsesWindowsConptyCsiURouting,
  createVisibleForegroundSampler
} from './windows-conpty-routing-policy'

export function installPaneAgentIdentity(session: PaneAgentIdentitySession): void {
  // Share expected-agent derivation between 133;D confirmation and visible resampling so their identity guards cannot drift.
  session.paneHasLiveHookAgentIcon = (state: ReturnType<typeof useAppStore.getState>): boolean => {
    const entry = state.agentStatusByPaneKey.get(session.cacheKey)
    return entry?.state !== 'done' && Boolean(agentTypeToIconAgent(entry?.agentType))
  }
  // One launch ladder serves finish confirmation and visible sampling; color replies prefer this pane's own agent.
  const panePane = (): PaneLaunchAgentPaneSlice => ({
    worktreeId: session.deps.worktreeId,
    tabId: session.deps.tabId,
    paneKey: session.cacheKey,
    startup: session.paneStartup
  })
  const resolveLaunchAgentCandidate = (
    state: ReturnType<typeof useAppStore.getState>
  ): string | undefined => resolvePaneLaunchAgentCandidate(state, panePane())
  session.paneExpectsLaunchAgent = (state: ReturnType<typeof useAppStore.getState>): boolean =>
    Boolean(resolveLaunchAgentCandidate(state))
  // Seed fresh-spawn confirmation for recognized agents on no-OSC shells such as Git Bash/cmd.
  session.resolveExpectedLaunchTuiAgent = (): TuiAgent | null => {
    const candidate = resolveLaunchAgentCandidate(useAppStore.getState())
    return isTuiAgent(candidate) ? candidate : null
  }
  // jcode themes itself; early OSC color replies can appear as composer text, so both main and renderer skip them.
  session.shouldAnswerPaneOscColorQueries = (): boolean =>
    paneShouldAnswerOscColorQueries(useAppStore.getState(), panePane())
  // Confirm leaked nested-shell 133;D for launch/hook-known agents even before any command read found them.
  session.paneHasKnownAgentIdentity = (): boolean => {
    const state = useAppStore.getState()
    const registeredLaunchAgent =
      state.agentLaunchConfigByPaneKey[session.cacheKey]?.identity?.agentType
    return (
      Boolean(state.paneForegroundAgentByPaneKey[session.cacheKey]?.agent) ||
      session.paneHasLiveHookAgentIcon(state) ||
      isTuiAgent(registeredLaunchAgent)
    )
  }
  session.clearStaleAgentTabTitleOnConfirmedShell = () =>
    clearStaleAgentTabTitleOnConfirmedShell(session)
  session.deferredCommandFinishedStatusDrop = null
  session.deferredConfirmedShellReconcile = null
  /** Confirmed shell return retires main’s latches using one acceptedStatusSeq anchor across the full ladder; deferred row removal is not newer evidence. A foreign delete/rebuild can reset the ordinal, but command-start already cancels normal relaunch races. */
  session.reconcileEndedProcessIfPaneQuiet = (armedAcceptedStatusSeq: number | undefined): void => {
    const current = useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey)
    if (current && current.acceptedStatusSeq !== armedAcceptedStatusSeq) {
      return
    }
    // Why: main's clear echoes back and would drop the result the deferred drop just kept.
    if (current && isRetainedProgramResult(current)) {
      return
    }
    // Reconcile main-only hook latches retained by live-pane drops; renderer rows/config already belong to the deferred drop, and main echoes its clear.
    window.api?.agentStatus?.reconcileEndedProcess?.(session.cacheKey)
  }
  session.visibleForegroundSamplePending = false
  session.visibleForegroundSampleSettled = false
  session.settleDeferredCommandFinishedStatusDrop = (
    options: { confirmedShell?: boolean; processExitConfirmed?: boolean } = {}
  ): void => {
    const dropStatus = session.deferredCommandFinishedStatusDrop
    const reconcile = session.deferredConfirmedShellReconcile
    session.deferredConfirmedShellReconcile = null
    if (options.confirmedShell || !dropStatus) {
      session.deferredCommandFinishedStatusDrop = null
      if (options.confirmedShell) {
        dropStatus?.()
        reconcile?.()
      }
      return
    }
    // Host-verifiable owners retain rows on unanswered reads; other panes keep cleanup. Keep the drop armed so a new command can cancel it.
    const dropUnlessVerifiable = (verifiable: boolean): void => {
      if (session.deferredCommandFinishedStatusDrop !== dropStatus) {
        return
      }
      session.deferredCommandFinishedStatusDrop = null
      if (!verifiable) {
        dropStatus()
        // Why: only a process-table-confirmed exit proves the agent's main-side latches are dead.
        if (options.processExitConfirmed) {
          reconcile?.()
        }
      }
    }
    void Promise.resolve(window.api?.agentStatus?.hasVerifiableAgentProcess?.(session.cacheKey))
      .then((verifiable) => dropUnlessVerifiable(verifiable === true))
      .catch(() => dropUnlessVerifiable(false))
  }
  session.isForegroundTrackingAllowed = (id: string): boolean => {
    if (isRemoteExecutionHostPtyId(id)) {
      return true
    }
    if (!navigator.userAgent.includes('Windows')) {
      return true
    }
    const state = useAppStore.getState()
    const tab = (state.tabsByWorktree[session.deps.worktreeId] ?? []).find(
      (candidate) => candidate.id === session.deps.tabId
    )
    const sessionMetadata = session.transport.getLocalSessionMetadata?.()
    const hasLiveLocalSession = sessionMetadata !== null && sessionMetadata !== undefined
    // WSL/remote panes cannot authorize native ConPTY bytes, so skip Windows scans that cannot affect routing.
    return isLocalNativeWindowsConpty({
      userAgent: navigator.userAgent,
      connectionId: hasLiveLocalSession ? null : (session.worktreeConnectionId ?? null),
      cwd: sessionMetadata?.cwd ?? session.deps.cwd,
      shellOverride: resolveWindowsShellOverride(
        sessionMetadata?.shellOverride ?? tab?.shellOverride,
        state.settings?.terminalWindowsShell
      ),
      executionHostId: hasLiveLocalSession ? LOCAL_EXECUTION_HOST_ID : session.executionHostId
    })
  }
  // The last 133;D code (only the next publish carries it) and a count of 133;D reports, so a
  // shell return identical to an earlier one still reads as new.
  const lastFinish: { exitCode: number | null; count: number } = { exitCode: null, count: 0 }
  const currentBindingKey = (): string | null => {
    const ptyId = session.transport.getPtyId()
    return ptyId ? `${ptyId}\0${session.remotePtyIncarnationId ?? ''}` : null
  }
  const isLocalWindowsConptyPane = (): boolean => {
    const ptyId = session.transport.getPtyId()
    return Boolean(
      ptyId &&
      !isRemoteExecutionHostPtyId(ptyId) &&
      navigator.userAgent.includes('Windows') &&
      session.isForegroundTrackingAllowed(ptyId)
    )
  }
  session.paneForegroundAgentTracker = createPaneForegroundAgentTracker({
    getPtyId: () => session.transport.getPtyId(),
    isTrackablePtyId: session.isForegroundTrackingAllowed,
    readForegroundProcess: (id, options) =>
      isRemoteExecutionHostPtyId(id)
        ? inspectRuntimeTerminalProcess(id, options)
        : window.api.pty.getForegroundProcess(id),
    confirmForegroundProcess: (id, options) =>
      isRemoteExecutionHostPtyId(id)
        ? inspectRuntimeTerminalProcess(id, options)
        : window.api.pty.confirmForegroundProcess(id),
    isRemotePtyId: isRemoteExecutionHostPtyId,
    getExpectedIncarnationId: () => session.remotePtyIncarnationId ?? null,
    publish: (entry) => {
      const exitCode = entry.shellForeground ? lastFinish.exitCode : null
      // An inconclusive read (neither in front) keeps the code, a Ctrl+Z's 148 too, for the read that settles it.
      if (entry.shellForeground || entry.agent != null) {
        lastFinish.exitCode = null
      }
      const shellReturn = entry.shellForeground ? { shellReturn: lastFinish.count } : {}
      const finish = exitCode === null ? shellReturn : { ...shellReturn, exitCode }
      useAppStore.getState().setPaneForegroundAgent(session.cacheKey, { ...entry, ...finish })
    },
    getPublishedEntry: () => useAppStore.getState().paneForegroundAgentByPaneKey[session.cacheKey],
    // Why lazy: the completion coordinator is installed after this tracker.
    onAgentProcessRead: (process) =>
      session.agentCompletionCoordinator?.observeForegroundAgentProcess(process),
    onForegroundProcessObserved: (processName) =>
      session.predictiveEcho?.setForegroundProgram(processName),
    hasKnownAgentIdentity: session.paneHasKnownAgentIdentity,
    needsRoutingConfirmationForAgent: (agent) =>
      agentUsesWindowsConptyCsiURouting(agent) && isLocalWindowsConptyPane(),
    onConfirmedShellForeground: (reason) => {
      session.predictiveEcho?.setForegroundProgram(null)
      settlePaneShellForeground(session, reason)
    },
    // Wrap callbacks so caller arguments cannot become options that reconcile an unproven exit.
    onCommandFinishedUnavailable: () => session.settleDeferredCommandFinishedStatusDrop(),
    onVisibleForegroundSettled: (outcome) => visibleForegroundSampler.onSettled(outcome)
  })
  const visibleForegroundSampler = createVisibleForegroundSampler({
    getBindingKey: currentBindingKey,
    isVisible: () => session.deps.isVisibleRef.current,
    isPending: () => session.visibleForegroundSamplePending,
    setPending: (pending) => {
      session.visibleForegroundSamplePending = pending
    },
    isSettled: () => session.visibleForegroundSampleSettled,
    setSettled: (settled) => {
      session.visibleForegroundSampleSettled = settled
    },
    getForeground: () => useAppStore.getState().paneForegroundAgentByPaneKey[session.cacheKey],
    setForeground: (entry) =>
      useAppStore.getState().setPaneForegroundAgent(session.cacheKey, entry),
    hasLiveHookAgentIcon: () => session.paneHasLiveHookAgentIcon(useAppStore.getState()),
    getHookAgent: () =>
      agentTypeToIconAgent(
        useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey)?.agentType
      ),
    isLocalWindowsConpty: isLocalWindowsConptyPane,
    expectsLaunchAgent: () => session.paneExpectsLaunchAgent(useAppStore.getState()),
    onVisiblePtyBound: (expectsAgent) =>
      session.paneForegroundAgentTracker.onVisiblePtyBound(expectsAgent)
  })
  // Bytes and main facts share command-finished policy to preserve drop/interrupt semantics across authority modes.
  session.handleCommandFinished = (bestEffortExitCode: number | null): void => {
    // A later command's code does not replace a Ctrl+Z's 148 that no settled read has carried yet.
    if (!isSuspendedAgentExitCode(lastFinish.exitCode)) {
      lastFinish.exitCode = bestEffortExitCode
    }
    lastFinish.count += 1
    session.clearCommandInferredPaneAgentAfterPtySideEffects()
    session.visibleForegroundSamplePending = false
    const shouldDeferStatusDrop = session.paneForegroundAgentTracker.onCommandFinished()
    if (!shouldDeferStatusDrop) {
      session.predictiveEcho?.setForegroundProgram(null)
    }
    // Commands can change HEAD/index; nudge git UI immediately instead of waiting for polling.
    dispatchTerminalCommandFinishedEvent(session.deps.worktreeId, bestEffortExitCode)
    const state = useAppStore.getState()
    const entry = state.agentStatusByPaneKey.get(session.cacheKey)
    const inferenceResult = session.flushPendingInterruptInference()
    const dropStatus = (): void => {
      if (inferenceResult === true) {
        session.dropCommandFinishedStatusIfSameTurn(entry, { allowInferredInterrupt: true })
        return
      }
      if (inferenceResult instanceof Promise) {
        void inferenceResult.then((applied) => {
          session.dropCommandFinishedStatusIfSameTurn(entry, {
            allowInferredInterrupt: applied === true
          })
        })
        return
      }
      session.dropCommandFinishedStatusIfSameTurn(entry)
    }
    if (shouldDeferStatusDrop) {
      // Retain identity through local shell confirmation, anchoring accepted-status ordinal once across the whole retry ladder.
      const armedAcceptedStatusSeq = entry?.acceptedStatusSeq
      session.deferredCommandFinishedStatusDrop = dropStatus
      session.deferredConfirmedShellReconcile = () =>
        session.reconcileEndedProcessIfPaneQuiet(armedAcceptedStatusSeq)
      return
    }
    session.deferredCommandFinishedStatusDrop = null
    session.deferredConfirmedShellReconcile = null
    dropStatus()
  }
  session.sampleVisiblePaneForegroundAgent = (forceRoutingConfirmation = false): void => {
    visibleForegroundSampler.sample(forceRoutingConfirmation)
  }
  session.startAcceptedInferredCommand = (agent) => {
    visibleForegroundSampler.noteCommandBinding()
    session.paneForegroundAgentTracker.onCommandStarted(agent)
  }
  session.requestKnownWindowsShiftEnterReconfirmation = (options?: { retainPending?: boolean }) => {
    const retainPending = options?.retainPending ?? true
    const foreground = useAppStore.getState().paneForegroundAgentByPaneKey[session.cacheKey]
    // Revoke display-only reattach/launch hints on input or exit evidence until provider confirmation restores routing authority.
    const mayReconfirm =
      foreground?.routingTrusted === true ||
      (!retainPending && foreground?.routingConfirmationPending === true)
    if (!foreground?.agent || !isTuiAgent(foreground.agent) || !mayReconfirm) {
      return
    }
    const usesShiftEnter = TUI_AGENT_CONFIG[foreground.agent].windowsShiftEnterEncoding === 'csi-u'
    const usesLocalCtrlEnter =
      TUI_AGENT_CONFIG[foreground.agent].ctrlEnterEncoding === 'csi-u' && isLocalWindowsConptyPane()
    if (!usesShiftEnter && !usesLocalCtrlEnter) {
      return
    }
    // No-OSC shells retain display hints but require fresh provider evidence before byte routing.
    useAppStore.getState().setPaneForegroundAgent(session.cacheKey, {
      agent: foreground.agent,
      agentEvidence: foreground.agentEvidence,
      routingRevoked: true,
      shellForeground: false
    })
    session.visibleForegroundSamplePending = false
    session.visibleForegroundSampleSettled = false
    // Hooks can suppress display sampling but cannot restore explicitly revoked byte authority.
    session.sampleVisiblePaneForegroundAgent(true)
    // Preserve main's Shift+Enter CSI-u retention on false title exits (Esc+CR submits in Pi),
    // while letting Ctrl+Enter-only agents drop pending authority immediately on agent exit.
    const keepPending = usesShiftEnter || retainPending
    if (keepPending && session.paneForegroundAgentTracker.hasReadInFlight()) {
      useAppStore.getState().setPaneForegroundAgent(session.cacheKey, {
        agent: foreground.agent,
        agentEvidence: foreground.agentEvidence,
        routingRevoked: true,
        shellForeground: false,
        routingConfirmationPending: true
      })
    }
  }
  session.commandLifecycle = createTerminalCommandLifecycle({
    onCommandStarted: () => {
      // New commands cancel prior finish cleanup; only a later confirmed shell boundary can retire identity.
      session.deferredCommandFinishedStatusDrop = null
      dismissRetainedProgramResult(session.cacheKey, useAppStore.getState())
      session.visibleForegroundSamplePending = false
      session.visibleForegroundSampleSettled = false
      visibleForegroundSampler.noteCommandBinding()
      // Typed aliases may widen confirmation timing but cannot supply routing evidence.
      session.paneForegroundAgentTracker.onCommandStarted(session.commandInferredPaneAgent)
    },
    onCommandFinished: session.handleCommandFinished
  })
  // OSC 133 swallowing is rendering hygiene and stays installed under every side-effect authority.
  session.commandLifecycle.attachXtermConsumer(session.pane.terminal)
}
