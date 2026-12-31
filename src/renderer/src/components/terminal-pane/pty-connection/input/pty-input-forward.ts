import { isPersonTypedTerminalInput } from '#shared/terminal/input/terminal-untyped-input'
import { notifyTerminalInputNotSent } from '../../input/terminal-input-not-sent-notice'
import { subscribeToTerminalInputData } from '../../input/terminal-user-input-signal'
import { rescalePixelMouseReport } from '../../emulation/terminal-capability-replies'
import { isPassiveTerminalInputReport } from '../../input/terminal-passive-input-report'
import { installTerminalImeCompositionRoute } from '../../input/ime/terminal-ime-composition-route'
import { useAppStore } from '@/store/index'
import { isTerminalQueryReply } from '../../../../../../shared/terminal/protocol/queries/terminal-query-reply'
import { isPtyLocked } from '@/lib/pane-manager/mobile-driver-state'
import {
  isPaneParsingReplay,
  isPaneReplaying
} from '@/lib/pane-manager/terminal-replay/replay-guard'
import {
  isXtermMouseReport,
  isXtermWheelCursorKey
} from '../../input/pointer/terminal-pointer-input-sequences'
import {
  createInterruptedLineGuard,
  shouldDropQuarantinedTerminalInput
} from '../../input/terminal-input-quarantine'
import {
  TERMINAL_FOCUS_IN_SEQUENCE,
  TERMINAL_FOCUS_OUT_SEQUENCE
} from '../../../../../../shared/terminal/protocol/input-modes/terminal-focus-reports'
import { isCodexPaneStale } from './codex-pane-stale'
import {
  installTerminalSelectionFitGuard,
  type TerminalSelectionFitGuard
} from '../../viewport/terminal-selection-fit-guard'
import {
  createSessionStaleMouseTrackingGuard,
  type StaleMouseTrackingSession
} from './session-stale-mouse-tracking-guard'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { InterruptInputIntent } from '../agent-identity/interrupt-input-intent'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { recordAdmittedTerminalUserInput } from '@/diagnostics/telemetry/telemetry'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { IDisposable } from '@xterm/xterm'

export type PtyInputForward = {
  terminalSelectionFitGuard: TerminalSelectionFitGuard | null
  forwardPtyInput: (data: string, wasUserInput?: boolean) => void
  /** True when this input is refused or belongs to a line that lost its start. */
  dropsInput: (ptyId: string | null, data: string, typed: boolean) => boolean
  sequencedInterruptStatusBaseline: AgentStatusEntry | null | undefined
  interruptStatusBaselineSequence: number
  onDataDisposable: { hasUserInputSignal: boolean; dispose: () => void }
  imeCompositionRouteDisposable: IDisposable
}

type PtyInputForwardSession = PaneSessionBase &
  PtyInputForward &
  InterruptInputIntent &
  StaleMouseTrackingSession &
  Pick<
    ConnectPanePtySession,
    | 'runtimeEnvironmentId'
    | 'worktreeConnectionId'
    | 'legacyRelayBridgePtyId'
    | 'syncPanePtyLayoutBinding'
    | 'restoredPtyIdForTransport'
    | 'tab'
    | 'interruptedLine'
    | 'sendDesktopQueryReplyImmediate'
    | 'isNativeWindowsConpty'
    | 'suppressNativeWindowsIdleCodexFocusReports'
    | 'captureAgentPreReadyInput'
    | 'noteTerminalInputForPty'
    | 'predictiveEcho'
    | 'viewportClaim'
    | 'cancelSuspendedShellCommandInference'
    | 'markAcceptedTerminalInputSent'
    | 'observeAcceptedShellCommandInput'
    | 'observeTitleOnlyInterrupt'
    | 'requestRecoveryForUndeliverableInput'
    | 'gridDriftProbe'
  >

type InputBlockSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'dropsInput' | 'captureAgentPreReadyInput'>

function isPaneInputBlocked(session: PaneSessionBase): boolean {
  const { tabId, worktreeId } = session.deps
  const panePtyId = session.transport.getPtyId()
  return (
    // Account switches change runtime auth; block stale-pane typing until restart, using persisted IDs during unbound reconnect windows.
    isCodexPaneStale({ tabId, worktreeId, panePtyId }) ||
    // Mobile driver lock withholds desktop input until explicit Take back restores input and dimensions.
    (panePtyId !== null && isPtyLocked(panePtyId))
  )
}

/** For a paste that skips `forwardPtyInput`. Ask once per paste: it can end the quarantine or join a typed draft. */
export function dropsBlockedPaste(session: InputBlockSession, text: string): boolean {
  return (
    isPaneInputBlocked(session) ||
    session.dropsInput(session.transport.getPtyId(), text, true) ||
    session.captureAgentPreReadyInput(text, true)
  )
}

// One subscription per document. Refuse before a paste or a pre-ready draft can queue it.
let inputAvailable: boolean | undefined
const startingPanes = new Map<PtyInputForwardSession, () => void>()

function inputAvailabilityChanged(open: boolean): void {
  inputAvailable = open
  if (!open) {
    for (const discard of startingPanes.values()) {
      discard()
    }
    startingPanes.clear()
  }
}

function previousPtyId(session: PtyInputForwardSession): string | undefined {
  const { tabId } = session.deps
  return (
    session.restoredPtyIdForTransport ??
    useAppStore.getState().terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[session.pane.leafId] ??
    (session.deps.paneTransportsRef.current.size <= 1 ? session.tab?.ptyId : undefined) ??
    undefined
  )
}

function paneInputGuard(session: PtyInputForwardSession) {
  const api = globalThis.window?.api?.pty
  const refuse = api?.refuseUnboundInput
  if (
    !refuse ||
    session.runtimeEnvironmentId ||
    session.worktreeConnectionId ||
    session.legacyRelayBridgePtyId
  ) {
    return (_id: string | null, data: string, typed: boolean): boolean =>
      shouldDropQuarantinedTerminalInput(session.deps.tabId, data) ||
      (typed && !isXtermMouseReport(data) && session.interruptedLine.shouldDropTyped(data))
  }
  if (inputAvailable === undefined) {
    api.onInputAvailability?.(inputAvailabilityChanged)
  }
  let unboundId: string | undefined
  const syncBinding = session.syncPanePtyLayoutBinding
  session.syncPanePtyLayoutBinding = (id) => {
    if (id && !session.disposed && session.transport.getPtyId() === id) {
      startingPanes.delete(session)
      api.bindInterruptedLine?.(unboundId ?? session.cacheKey, id)
      unboundId = undefined
    }
    syncBinding(id)
  }
  let ended = false
  const discard = (): void => {
    if (
      !session.disposed &&
      !session.transport.getPtyId() &&
      session.transport.isHoldingInput?.()
    ) {
      session.transport.discardPreconnectInput?.()
      unboundId = previousPtyId(session) ?? session.cacheKey
      if (refuse(unboundId, { endsLine: ended })) {
        notifyTerminalInputNotSent(session.deps.tabId)
      }
    }
  }
  return (id: string | null, data: string, typed: boolean): boolean => {
    if (!typed) {
      return false
    }
    if (shouldDropQuarantinedTerminalInput(session.deps.tabId, data)) {
      return true
    }
    if (id && unboundId) {
      api.bindInterruptedLine?.(unboundId, id)
      unboundId = undefined
    }
    if (id && inputAvailable !== false) {
      return false
    }
    if (!isPersonTypedTerminalInput(data, { excludeQueryReplies: false })) {
      return !inputAvailable
    }
    if (!id) {
      const key = previousPtyId(session) ?? session.cacheKey
      if (inputAvailable) {
        if (api.refuseLineSuffix?.(unboundId ?? key, data)) {
          return true
        }
        if (session.transport.isHoldingInput?.()) {
          ended = data.endsWith('\r') || data.endsWith('\n') || data.endsWith('\x03')
          startingPanes.set(session, discard)
        }
        return false
      }
      unboundId = key
    }
    if (refuse(id ?? unboundId ?? session.cacheKey, data)) {
      notifyTerminalInputNotSent(session.deps.tabId)
    }
    return true
  }
}

export function installPtyInputForward(session: PtyInputForwardSession): void {
  session.interruptedLine = createInterruptedLineGuard()
  session.dropsInput = paneInputGuard(session)
  const staleMouseTrackingGuard = createSessionStaleMouseTrackingGuard(session)
  session.forwardPtyInput = (data: string, wasUserInput = false): void => {
    if (wasUserInput) {
      noteTerminalWebglAtlasTyping()
    }
    // During replay, drop query replies and pointer-generated mouse/arrows but preserve typing; stale TUI modes could send reports or recall history in the fresh shell (replay-guard.ts).
    if (
      isPaneReplaying(session.deps.replayingPanesRef, session.pane.id) &&
      ((!wasUserInput &&
        // Output from before the replay can still ask.
        (!isTerminalQueryReply(data) ||
          isPaneParsingReplay(session.deps.replayingPanesRef, session.pane))) ||
        isXtermMouseReport(data) ||
        (isXtermWheelCursorKey(data) && session.pane.terminal.buffer.active.type === 'alternate'))
    ) {
      return
    }
    const currentPtyId = session.transport.getPtyId()
    // Protocol replies keep the TUI responsive while an account notice blocks typing; user-typed modified F3 shares CPR bytes and stays typing.
    if (!wasUserInput && isTerminalQueryReply(data)) {
      session.sendDesktopQueryReplyImmediate(data)
      return
    }
    if (isPaneInputBlocked(session)) {
      session.clearPendingTerminalInputIntent()
      return
    }
    if (wasUserInput) {
      staleMouseTrackingGuard.observeUserInput(isXtermMouseReport(data))
    }
    if (
      session.isNativeWindowsConpty &&
      session.suppressNativeWindowsIdleCodexFocusReports &&
      (data === TERMINAL_FOCUS_IN_SEQUENCE || data === TERMINAL_FOCUS_OUT_SEQUENCE)
    ) {
      // Why: Codex can leave focus reporting armed after a Windows turn, but
      // disabling the mode would permanently silence focus events on resume.
      return
    }
    if (session.dropsInput(currentPtyId, data, wasUserInput)) {
      session.clearPendingTerminalInputIntent()
      return
    }
    if (session.captureAgentPreReadyInput?.(data, wasUserInput)) {
      session.clearPendingTerminalInputIntent()
      return
    }
    if (!wasUserInput && !isPassiveTerminalInputReport(data)) {
      session.noteTerminalInputForPty(currentPtyId)
    }
    // Why xterm's provenance: its own focus reports reach onData too, and no person typed them.
    const inputKind = wasUserInput ? 'driving' : 'query-reply'
    const intent = session.pendingTerminalInputIntentFor(data)
    // Missed DOM keydowns can still yield exact Ctrl+C/Escape bytes; infer only on acknowledged transports, excluding fire-and-forget SSH.
    const acknowledgedIntent = intent ?? session.inferIntentFromExactTerminalInput(data)
    if (acknowledgedIntent && session.transport.sendInputAccepted) {
      session.predictiveEcho?.onBoundaryInput()
      const interruptStatusBaseline =
        useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey) ?? null
      // Why: equal snapshots retain double-Escape semantics while older snapshots lose ack races.
      if (session.sequencedInterruptStatusBaseline !== interruptStatusBaseline) {
        session.sequencedInterruptStatusBaseline = interruptStatusBaseline
        session.interruptStatusBaselineSequence += 1
      }
      const capturedBaselineSequence = session.interruptStatusBaselineSequence
      session.viewportClaim.claimForUserActivity(data)
      if (acknowledgedIntent === 'ctrl-c') {
        // Async acknowledgments must not delay fresh inference after cancelling an oversized line.
        session.cancelSuspendedShellCommandInference()
      }
      session.clearPendingTerminalInputIntent()
      const writePromise = session.transport
        .sendInputAccepted(data, inputKind)
        .then((accepted): boolean | Promise<boolean> | null => {
          if (accepted) {
            if (wasUserInput) {
              recordAdmittedTerminalUserInput()
            }
            // Why: rejected writes use transport recovery and must not arm a parser probe.
            session.markAcceptedTerminalInputSent()
            session.observeAcceptedShellCommandInput(data)
            session.observeAcceptedTerminalInput(data, acknowledgedIntent)
            const immediateResult = session.interruptInference.observeInputIntent(
              acknowledgedIntent,
              interruptStatusBaseline,
              capturedBaselineSequence
            )
            session.observeTitleOnlyInterrupt()
            return immediateResult ?? null
          }
          // Frozen-pane Escape/Ctrl+C rejects must still arm unbound recovery.
          session.requestRecoveryForUndeliverableInput()
          return null
        })
        .catch((err) => {
          console.warn('[agent-interrupt] acknowledged terminal input failed:', err)
          return null
        })
      session.setPendingTerminalInputWrite(writePromise)
      return
    }
    if (intent) {
      session.predictiveEcho?.onBoundaryInput()
      session.viewportClaim.claimForUserActivity(data)
      if (session.transport.sendInput(data, inputKind)) {
        if (wasUserInput) {
          recordAdmittedTerminalUserInput()
        }
        session.markAcceptedTerminalInputSent()
        session.observeAcceptedShellCommandInput(data)
        session.observeAcceptedTerminalInput(data, intent)
      } else {
        session.requestRecoveryForUndeliverableInput()
      }
      session.clearPendingTerminalInputIntent()
      return
    }
    session.viewportClaim.claimForUserActivity(data)
    const sent = session.predictiveEcho?.isRemote()
      ? session.predictiveEcho.runForwardedInput(() => session.transport.sendInput(data, inputKind))
      : session.transport.sendInput(data, inputKind)
    if (sent) {
      if (wasUserInput) {
        recordAdmittedTerminalUserInput()
      }
      session.predictiveEcho?.onUserInput(data, wasUserInput)
      session.markAcceptedTerminalInputSent()
      session.observeAcceptedShellCommandInput(data)
      session.observeAcceptedTerminalInput(data)
      session.observeSentTerminalInputIntent(data)
    } else {
      session.predictiveEcho?.onBoundaryInput()
      session.clearPendingTerminalInputIntent()
      session.requestRecoveryForUndeliverableInput()
    }
  }
  // Bind once so provenance survives deferred input without allocating per-keystroke closures.
  const forwardUserInput = (data: string): void => session.forwardPtyInput(data, true)
  const forwardUnclassifiedInput = (data: string): void => session.forwardPtyInput(data, false)
  const subscription = subscribeToTerminalInputData(
    session.pane.terminal,
    (rawData, wasUserInput) => {
      // Rescale before deferral so the report uses the geometry xterm measured the click on.
      const data = rescalePixelMouseReport(session.pane.terminal, rawData)
      const forward = wasUserInput ? forwardUserInput : forwardUnclassifiedInput
      if (session.deps.deferPtyInput) {
        session.deps.deferPtyInput(session.pane.id, data, forward)
        return
      }
      forward(data)
    }
  )
  session.onDataDisposable = {
    hasUserInputSignal: subscription.hasUserInputSignal,
    dispose() {
      startingPanes.delete(session)
      subscription.dispose()
    }
  }
  session.imeCompositionRouteDisposable = installTerminalImeCompositionRoute({
    terminalElement: session.pane.terminal.element,
    terminal: session.pane.terminal,
    capturedTransport: session.transport,
    getCurrentTransport: () => session.deps.paneTransportsRef.current.get(session.pane.id)
  })
  session.terminalSelectionFitGuard = installTerminalSelectionFitGuard(session.pane.terminal, () =>
    session.gridDriftProbe.schedule(true)
  )
}
