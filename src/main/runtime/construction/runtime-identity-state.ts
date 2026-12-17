import type { TerminalIdentitySource } from '../terminal/identity/terminal-identity-source'
import { mainBindsUnendedTerminal } from '../terminal/surface/main-pane-verdict'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalAgent } from '../../../shared/agent-status/identity/terminal-agent'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import type { PtyIncarnationId } from '../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { RuntimePtyController } from '../terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import { MailPointerRepointScheduler } from '../orchestration/mailbox/notifications/mail-pointer-repoint-scheduler'
import { RuntimeTerminalWaiterRegistry } from '../terminal/wait/terminal-waiter-registry'
import { writeRefused } from '../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import type { TuiIdleEvidenceSource } from '../terminal/wait/tui-idle-evidence-source'
import {
  awaitsTerminalLaunchPaint,
  hasTerminalCommandPainted
} from '../terminal/input/terminal-command-paint-record'
import {
  TUI_IDLE_POLL_INTERVAL_MS,
  TUI_IDLE_QUIESCENCE_MS
} from '../terminal/wait/terminal-idle-policy'
import { LazyRuntimeTerminalWait, LazyRuntimeTerminalWriter } from './lazy-runtime-terminal-io'
import type { PtyLivenessVerdict } from '../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { MobileSessionTabSubscription } from './mobile-session-tab-subscription'
import { RuntimeSessionIdentityState } from './runtime-session-identity-state'
export type { MobileSessionTabSubscription } from './mobile-session-tab-subscription'

export type ClientHostedPageObservation = MobileSessionTabSubscription | symbol

export abstract class OrcaRuntimeWithRuntimeId extends RuntimeSessionIdentityState {
  /** Rank launch authority first, then foreground evidence for agents Orca did not launch. */
  getPaneTerminalAgent(ptyId: string | null | undefined): TerminalAgent | null {
    const pty = ptyId ? this.ptysById.get(ptyId) : undefined
    return pty?.launchAgent ?? pty?.foregroundAgent ?? pty?.launchCommandAgent ?? null
  }

  protected getPaneAgentForTuiIdle(ptyId: string | null | undefined): TuiAgent | null {
    const agent = this.getPaneTerminalAgent(ptyId)
    return isTuiAgent(agent) ? agent : null
  }

  protected abstract hasUnexpectedLaunchComposerText(
    ptyId: string,
    readScreen?: () => readonly string[] | null
  ): boolean

  protected deliveryRecheckTimersByPtyId = new Map<string, ReturnType<typeof setTimeout>>()

  // Sequence authoritative graph statements to distinguish absent surfaces from unpublished ones.
  protected abstract readonly graphSequence: number

  protected abstract readonly leaves: TerminalIdentitySource['leaves']

  // Index per-keystroke output by PTY so redraw cost does not scale with all open terminals.
  protected leavesByPtyId = new Map<string, readonly RuntimeLeafRecord[]>()

  abstract readonly handles: TerminalIdentitySource['handles']

  protected abstract readonly handleByLeafKey: TerminalIdentitySource['leafHandles']

  protected abstract readonly handleByPtyId: TerminalIdentitySource['reverse']

  protected abstract readonly handleByPtyIncarnation: TerminalIdentitySource['incarnations']

  // Fence predecessor aliases until the announced replacement's spawn commit binds its pane.
  protected pendingPtyHandleReplacementFences = new Map<
    string,
    {
      incarnationId: PtyIncarnationId
      staleHandles: Set<string>
      pendingRegistration: boolean
    }
  >()

  protected readonly mailPointerRepointScheduler = new MailPointerRepointScheduler((handle) =>
    this.repointPendingMessagesForHandle(handle)
  )

  protected abstract readonly syntheticTerminalHandles: TerminalIdentitySource['synthetic']

  protected detachedPreAllocatedLeaves = new Map<string, RuntimeLeafRecord>()

  protected graphSyncCallbacks: (() => void)[] = []

  protected readonly terminalWaiters = new RuntimeTerminalWaiterRegistry()

  protected readonly terminalWriter = new LazyRuntimeTerminalWriter([
    (...args) => this.ptyController?.write(...args) ?? false,
    (ptyId) => this.getPtyWriteHostPlatform(ptyId),
    (ptyId) => this.getPtyAgent(ptyId),
    (ptyId, data, inputKind) =>
      this.ptyController?.writeWithSettlement?.(ptyId, data, inputKind) ??
      writeRefused('provider_cannot_settle'),
    (ptyId) => this.claimIdleShellPromptForPty(ptyId)
  ])

  // Every tui-idle site must rank the same pane evidence identically.
  protected readonly tuiIdleEvidenceSource: TuiIdleEvidenceSource = {
    quiescenceMs: TUI_IDLE_QUIESCENCE_MS,
    getAdoptedPtyIdleStatus: (pty) => this.getAdoptedPtyExplicitIdleStatus(pty),
    getPaneAgent: (ptyId) => this.getPaneAgentForTuiIdle(ptyId),
    getFirstPartyAgentStatus: (ptyId) =>
      (ptyId ? this.ptysById.get(ptyId)?.lastExplicitAgentStatus : null) ?? null,
    getHookTurn: (ptyId, agent) => this.readTuiIdleHookTurnForPty(ptyId, agent),
    readScreenLines: (ptyId) => this.readLiveTerminalScreenLines(ptyId),
    readRuledScreen: (ptyId) => this.readRuledScreen(ptyId),
    readCaughtUpRuledScreen: (ptyId) => this.readCaughtUpRuledScreen(ptyId),
    getOutputClockAt: (ptyId) => this.readOutputClockAt(ptyId),
    isSettledForDelivery: (ptyId) => this.isAgentSettledForDelivery(ptyId),
    hasEmptyInputComposer: (ptyId) =>
      this.readCaughtUpComposerTypedText(ptyId) === '' && !this.isPtyAwaitingUserInput(ptyId),
    readCursorLineContext: (ptyId, rows) => this.readCaughtUpCursor(ptyId, rows),
    hasUnexpectedLaunchComposerText: (ptyId, readScreen) =>
      this.hasUnexpectedLaunchComposerText(ptyId, readScreen),
    readScreenClearingBlockedTail: (ptyId) => this.readScreenClearingBlockedTailForPty(ptyId)
  }

  protected readonly terminalWait = new LazyRuntimeTerminalWait(
    {
      ...this.tuiIdleEvidenceSource,
      getTerminalPty: (handle, condition) =>
        condition === 'exit'
          ? this.getExitWaitPtyForHandle(handle)
          : this.getTerminalPtyForHandle(handle),
      exitUnsettled: (pty) =>
        pty.lastExitCode === null &&
        mainBindsUnendedTerminal(this, pty.ptyId, this.ptyLivenessVerdictByPtyId.get(pty.ptyId)),
      startVisibleReadProbe: (waiter, waiterTimeoutMs, agent) =>
        this.startTuiIdleVisibleReadProbe(waiter, waiterTimeoutMs, agent)
    },
    this.terminalWaiters,
    {
      ...this.tuiIdleEvidenceSource,
      intervalMs: TUI_IDLE_POLL_INTERVAL_MS,
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      getForegroundProcess: (ptyId) => this.ptyController?.getForegroundProcess(ptyId) ?? null,
      hasCommandPainted: (ptyId) => hasTerminalCommandPainted(this.ptysById.get(ptyId) ?? {}),
      awaitsLaunchPaint: (ptyId) => awaitsTerminalLaunchPaint(this.ptysById.get(ptyId) ?? {}),
      // Runtime emulator reads avoid a provider round trip on every poll.
      readVisibleScreen: (ptyId) =>
        this.headlessTerminals.has(ptyId)
          ? this.readHeadlessVisibleTerminalState(ptyId).then(
              (screen) => screen?.lines.join('\n') ?? null
            )
          : null,
      resolve: (waiter, result) => this.terminalWaiters.resolve(waiter, result),
      requestReattachedRepaint: (ptyId) => this.requestReattachedRepaint(ptyId),
      confirmRestTitle: (ptyId, agent) => this.confirmReattachedRestTitle(ptyId, agent)
    }
  )

  protected ptyControllerGeneration = 0
  protected ptyController: RuntimePtyController | null = null

  protected readonly ptyLivenessVerdictByPtyId = new Map<
    string,
    { verdict: PtyLivenessVerdict; observedAt: number }
  >()

  protected ptyLivenessObservationSequence = 0
}
