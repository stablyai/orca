import type { EarlyAttachOutput } from '#shared/terminal/pty/lifecycle/early-attach-output'
import type { PtyCellSize } from '#shared/terminal/pty/pty-cell-size'
import type { TerminalBufferKind } from '#shared/terminal/predictive-echo/contracts'
import type { PtyMainBufferSnapshot } from '#shared/terminal/replay/pty-main-buffer-snapshot'
import type { TerminalColdRestore } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimeTerminalAttention } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { PaintedRestorePane } from '#shared/terminal/replay/painted-restore-ack'
import type {
  PtyFencedTerminationRequest,
  PtyFencedTerminationOutcome
} from '#shared/terminal/pty/lifecycle/pty-fenced-termination'
import type { ResourceViewAdmission } from '#shared/diagnostics/resource-view-admission'
import type { SpawnIntent } from '#shared/terminal/pty/admission/spawn-admission-contract'
import type {
  TerminalLaunchResult,
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type { StartupCommandDelivery } from '#shared/agent-launch/startup/codex-startup-delivery'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import type {
  TerminalLeafMoveRequest,
  TerminalLeafMoveResult
} from '#shared/workspace-layout/terminal-topology/terminal-leaf-move'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import type {
  PtyListedSession,
  PtySessionListScope
} from '#shared/terminal/pty/lifecycle/pty-listed-session'
import type { PtyMainDeliveryDiagnostics } from '#shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import type {
  PtyRendererDeliveryHealthReply,
  PtyRendererDeliveryStateReport
} from '#shared/terminal/pty/diagnostics/pty-renderer-delivery-health'
import type {
  AgentKind,
  LaunchSource,
  RequestKind
} from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { TerminalViewAttributes } from '#shared/terminal/protocol/queries/terminal-view-attributes'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { TerminalPanePlacement } from '#shared/workspace-layout/terminal-topology/terminal-pane-placement'
import type { AgentPaneLaunchRequest } from '#shared/agent-launch/contracts/agent-pane-launch-request'
import type { SessionOptionValue } from '#shared/native-chat/input/native-chat-session-options'
import type { PtyManagementApi } from './pty-management-api'
import type { PtyPaneAttachApi } from './pty-pane-attach-api'
import type { PtyStreamEventsApi } from './pty-stream-events-api'
import type { TerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { CodexSharedServerStatus } from '#shared/agent-launch/startup/codex-shared-server-command'
import type {
  NewerDaemonHeldScreen,
  NewerDaemonReopenResult
} from '#shared/terminal/daemon/newer-daemon-hold'

export type PtyApi = PtyPaneAttachApi &
  PtyStreamEventsApi & {
    spawn: (opts: {
      cols: number
      rows: number
      cell?: PtyCellSize
      cwd?: string
      env?: Record<string, string>
      envToDelete?: string[]
      command?: string
      commandDelivery?: 'renderer' | 'provider'
      launchConfig?: SleepingAgentLaunchConfig
      resumeProviderSession?: AgentProviderSessionMetadata
      resumeOrigin?: 'saved'
      launchToken?: string
      launchAgent?: TuiAgent
      trustWorktreeId?: string
      startupCommandDelivery?: StartupCommandDelivery
      connectionId?: string | null
      worktreeId?: string
      sessionId?: string
      shellOverride?: string
      projectRuntime?: ProjectExecutionRuntimeResolution
      terminalKittyKeyboardProtocol?: boolean
      terminalColorQueryReplies?: { foreground?: string; background?: string }
      // Set before the first byte so the delivery gate owns spawn-time queries.
      initiallyHidden?: boolean
      // Attach to `sessionId` or start nothing; older mains ignore it.
      attachOnlyView?: boolean
      // Main persists the pane-to-PTY binding before replying so SIGKILL cannot lose ownership.
      tabId?: string
      leafId?: string
      // Stop this PTY before restarting; otherwise a live pane owner is reattached.
      replacesPtyId?: string
      // Which tab and leaf a fresh PTY joins; older mains ignore it.
      placement?: TerminalPanePlacement
      // Visible restores are `user-resume`, hidden ones `automatic-restore`; the fork gate validates.
      spawnIntent?: SpawnIntent
      // A restore no user act asked for; main holds it for a stopped WSL distro. Older mains ignore it.
      wslPassiveRestore?: true
      agentLaunch?: AgentPaneLaunchRequest
      // The options `command` applies; older mains ignore it.
      launchSessionOptions?: Record<string, SessionOptionValue>
      // Main emits agent_started only after a successful spawn.
      telemetry?: { agent_kind: AgentKind; launch_source: LaunchSource; request_kind: RequestKind }
    }) => Promise<
      TerminalLaunchResult & {
        id: string
        /** Which lifetime of `id` this reply named; absent when the execution host predates the field. */
        incarnationId?: string
        appliedCell?: PtyCellSize
        snapshot?: string
        snapshotCols?: number
        snapshotRows?: number
        snapshotPrefixAnsi?: string
        snapshotFrameAnsi?: string
        snapshotFrameRestoreAnsi?: string
        snapshotKittyKeyboardFlags?: number
        snapshotTerminalOwner?: 'shell'
        snapshotSeq?: number
        earlyOutput?: EarlyAttachOutput
        isReattach?: boolean
        isAlternateScreen?: boolean
        replay?: string
        sessionExpired?: boolean
        coldRestore?: TerminalColdRestore
        startupCwdFallback?: { kind: 'worktree'; cwd: string }
        /** Host verdict on the shell-ready marker; absent when the execution host predates the field. */
        shellReadyArmed?: boolean
        effectiveShellOverride?: string
      }
    >
    write: (id: string, data: string, inputKind: TerminalInputKind) => void
    /** Genuine xterm input admitted by a local or remote transport; carries no terminal bytes. */
    noteUserInput?: () => void
    /** `requireWriteSettlement` waits for the provider's acknowledgment on any provider. */
    writeAccepted: (
      id: string,
      data: string,
      inputKind: TerminalInputKind,
      options?: { requireWriteSettlement?: true; requireStartupDialog?: string }
    ) => Promise<boolean>
    evaluateDraftHook?: (
      id: string,
      data: string,
      inputKind: TerminalInputKind,
      enter: boolean
    ) => Promise<{ allowed: true; text: string; enter: boolean } | { allowed: false }>
    onWriteUnavailable?: (
      callback: (payload: { id: string; inputClosed?: true }) => void
    ) => () => void
    resize: (id: string, cols: number, rows: number, cell?: PtyCellSize) => void
    claimViewport: (id: string, cols: number, rows: number) => void
    /** Who besides this window is viewing or typing into these PTYs; empty for unknown ids. */
    getTerminalAttention: (ids: string[]) => Promise<Record<string, RuntimeTerminalAttention>>
    reportGeometry: (id: string, cols: number, rows: number) => void
    signal: (id: string, signal: string) => void
    clearBuffer: (id: string) => void
    resetInputModes: (id: string) => void
    killFenced: (request: PtyFencedTerminationRequest) => Promise<PtyFencedTerminationOutcome>
    /** False when another window owns the PTY. `replaced` keeps the restarting pane. */
    kill: (
      id: string,
      opts?: { keepHistory?: boolean; replaced?: boolean }
    ) => Promise<void | false>
    /** Whether Agent Sleep may stop this terminal now (main refuses while orchestration mail or a pending
     *  Dispatch waits), and the handle its pane answers to, kept on the sleep record across restarts. */
    sleepAdmitted: (
      id: string,
      paneKey: string
    ) => Promise<{ admitted: boolean; terminalHandle: string | null }>
    /** Acknowledge the pane that actually painted the restored frame. */
    ackColdRestore: (id: string, pane?: PaintedRestorePane) => void
    /** Hidden-output recovery painted main's snapshot; retires the hidden-delivery drop latch. */
    ackHiddenOutputRestoreApplied: (id: string, hiddenDropEpisode?: number) => void
    ackData: (id: string, charCount: number, processedChars?: number) => void
    onDeliveryResyncRequest: (callback: (payload: { requestId: number }) => void) => () => void
    respondDeliveryResync: (payload: {
      requestId: number
      processedCharsByPty: Record<string, number>
    }) => void
    /** Invoke still reaches main when main-to-renderer push delivery is broken. */
    reportRendererDeliveryState: (
      report: PtyRendererDeliveryStateReport
    ) => Promise<PtyRendererDeliveryHealthReply>
    onDeliveryReset?: (listener: (restarted: boolean) => void) => () => void
    /** This window keeps what is typed into the terminal until its shell has it, also while the backend is away. */
    keepsInput?: (id: string) => boolean
    onInputAvailability?: (listener: (available: boolean) => void) => () => void
    refuseLineSuffix?: (id: string, data: string) => boolean
    refuseUnboundInput?: (id: string, data: string | { endsLine: boolean }) => boolean
    bindInterruptedLine?: (previous: string, id: string) => void
    reportLostPreviewInput?: (id: string) => void
    /** Runs once typing reaches terminals again; at once when it already does. */
    whenInputReturns?: (run: () => void) => void
    onLostPreviewInput?: (listener: (id: string) => void) => () => void
    onDroppedReconnectInput?: (listener: (ptyIds: string[]) => void) => () => void
    onReconnected?: (listener: () => void) => () => void
    /** Distinguishes a detached pty:data listener from a dead push channel. */
    getPtyDataListenerCount: () => number
    /** Releases sends main held until this page registered its pty:data dispatcher. */
    rendererDispatcherReady: () => void
    setActiveRendererPty: (id: string, active: boolean) => void
    setRendererPtyVisible: (id: string, visible: boolean) => void
    /** The user opened a pane that is still attaching: its history no longer waits behind hidden ones. */
    prioritizeRestore: (id: string) => void
    /** Hidden panes may skip renderer bytes after model ingestion; reveal restores a snapshot or mounted tail. */
    setHiddenRendererPty: (
      id: string,
      hidden: boolean,
      retainGraphics?: boolean,
      retainTail?: boolean
    ) => void
    /** Ref-counted raw-byte consumers suppress the hidden-delivery gate. */
    setPtyDeliveryInterest: (id: string, interested: boolean) => void
    /** Main uses the composed appearance for hidden-PTY OSC/DSR color replies. */
    publishTerminalViewAttributes: (attributes: TerminalViewAttributes) => void
    hasChildProcesses: (id: string) => Promise<boolean>
    getForegroundProcess: (id: string) => Promise<string | null>
    inspectProcess: (
      id: string,
      options?: {
        expectedIncarnationId?: string
        scanChildProcesses?: boolean
        includeForegroundCommandLines?: boolean
        runningWorkSinceMs?: number
        runningWorkCheckId?: string
        steadyState?: boolean
        jobMembershipOnly?: boolean
        foregroundOnly?: boolean
        /** A person is closing this terminal, so the check waits for a restarting backend. */
        closing?: boolean
      }
    ) => Promise<TerminalProcessInspection>
    cancelRunningWorkCheck: (checkId: string) => void
    confirmForegroundProcess: (id: string) => Promise<string | null>
    /** The host proved a dead program left mouse tracking armed; false also means it could not tell. */
    confirmMouseTrackingStale: (id: string) => Promise<boolean>
    /** Whether an agent in this local terminal waits for the editor it opened for its prompt. */
    isPromptEditorOpen: (id: string) => Promise<boolean>
    /** Local panes only; never joined for any other pane. */
    isCodexOnSharedServer: (id: string) => Promise<CodexSharedServerStatus>
    /** Runs the fix with the pane's own Codex; true only once verified. Local panes only. */
    disableCodexSharedServerAutoStart: (id: string) => Promise<boolean>
    stopCodexSharedServer: (id: string) => Promise<boolean>
    /** True only for local panes missing the daemon claude function and using a deselected account. */
    openedBeforeClaudeAccounts: (
      id: string,
      target: { runtime: 'host' } | { runtime: 'wsl'; wslDistro: string }
    ) => Promise<boolean>
    /** Checks saved Claude config for local host panes; false for other panes. */
    claudeDiffPanelMayAutoOpen: (
      id: string,
      target: { runtime: 'host' } | { runtime: 'wsl'; wslDistro: string }
    ) => Promise<boolean>
    /** A held local session's last saved screen, read without spawning. */
    readNewerDaemonHeldScreen: (sessionId: string) => Promise<NewerDaemonHeldScreen | null>
    /** Stops the newer daemons; reopened only once each is confirmed exited. */
    reopenNewerDaemonTerminals: () => Promise<NewerDaemonReopenResult>
    getCwd: (id: string) => Promise<string>
    getSize: (id: string) => Promise<{ cols: number; rows: number } | null>
    listSessions: (
      scope?: PtySessionListScope,
      admission?: ResourceViewAdmission
    ) => Promise<PtyListedSession[]>
    getAuthoritativeBufferSnapshotCapabilities?: (
      ids: string[]
    ) => Promise<{ id: string; authoritative: boolean | null }[]>
    /** Local sessions the provider answers are absent; omitted where no local main owns sessions. */
    getGoneSessionIds?: (ids: string[]) => Promise<string[]>
    hasPty: (id: string) => Promise<boolean | null>
    moveLeafToNewTab: (request: TerminalLeafMoveRequest) => Promise<TerminalLeafMoveResult>
    getMainBufferSnapshot: (
      id: string,
      opts?: { scrollbackRows?: number }
    ) => Promise<PtyMainBufferSnapshot | null>
    /** Commands that give one screen of a rebuilt view the Kitty images its placeholder cells name. */
    getPlaceholderImages: (
      id: string,
      imageIds: number[],
      screen: TerminalBufferKind,
      paintedSeq?: number
    ) => Promise<string[]>
    getRendererDeliveryDebugSnapshot: () => Promise<{
      pendingPtyCount: number
      pendingChars: number
      maxPendingCharsByPty: number
      rendererInFlightPtyCount: number
      rendererInFlightChars: number
      maxRendererInFlightCharsByPty: number
      activeRendererPtyCount: number
      flushScheduled: boolean
      peakPendingChars: number
      peakMaxPendingCharsByPty: number
      peakRendererInFlightChars: number
      peakMaxRendererInFlightCharsByPty: number
      ackGatedFlushSkipCount: number
      hiddenDeliveryGatedPtyCount: number
      hiddenDeliveryGatedVisiblePtyCount: number
      hiddenDeliveryGatedActivePtyCount: number
      deliveryInterestPtyCount: number
      hiddenDeliveryDroppedChars: number
      hiddenDeliveryDroppedChunks: number
      pendingDroppedChars: number
      diagnostics: PtyMainDeliveryDiagnostics
      rendererLifecycleResetCount: number
      lastLifecycleResetClearedChars: number
      rendererPtyDispatcherReady: boolean
      rendererDispatcherReadyForcedCount: number
    }>
    resetRendererDeliveryDebug: () => Promise<void>
    onSerializeBufferRequest: (
      callback: (data: {
        requestId: string
        ptyId: string
        opts?: { scrollbackRows?: number }
      }) => void
    ) => () => void
    onClearBufferRequest: (callback: (data: { ptyId: string }) => void) => () => void
    onResetInputModesRequest: (callback: (data: { ptyId: string }) => void) => () => void
    sendSerializedBuffer: (
      requestId: string,
      snapshot: {
        data: string
        cols: number
        rows: number
        seq?: number
        lastTitle?: string
        kittyKeyboardFlags?: number
      } | null
    ) => void
    declarePendingPaneSerializer: (paneKey: string) => Promise<number>
    settlePaneSerializer: (paneKey: string, gen: number) => Promise<void>
    clearPendingPaneSerializer: (paneKey: string, gen: number) => Promise<void>
    reportRendererSerializerReady?: (ptyId: string) => Promise<void>
    management: PtyManagementApi
  }
