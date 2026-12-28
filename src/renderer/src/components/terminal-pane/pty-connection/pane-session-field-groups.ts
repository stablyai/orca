import type { ConnectPanePtySession } from './connect-pane-pty-session'
import type { HiddenOutputRestoreState } from './output-restore/hidden-output-restore-state'
import type { HiddenOutputRestoreDrain } from './output-restore/hidden-output-restore-drain'
import type { HiddenOutputRestoreAbandon } from './output-restore/hidden-output-restore-abandon'
import type { HiddenOutputRestoreChunk } from './output-restore/hidden-output-restore-chunk'
import type { HiddenOutputFloodRepaint } from './output-restore/hidden-output-flood-repaint'
import type { HiddenOutputRestoreSnapshot } from './output-restore/hidden-output-restore-snapshot'
import type { HiddenOutputRestoreRequestMembers } from './output-restore/hidden-output-restore-request-members'
import type { PaneAgentTitleLifecycle } from './agent-identity/pane-agent-title-lifecycle'
import type { RendererOwnedPaneStatus } from './agent-identity/renderer-owned-pane-status'
import type { PtyResizeForward } from './geometry/pty-resize-forward'
import type { PtyResizeGeometry } from './geometry/pty-resize-geometry'
import type { ReadPaneSize } from './geometry/read-pane-size'
import type { ForegroundGridDriftProbe } from './geometry/foreground-grid-drift-probe'
import type { PaneViewportClaim } from './geometry/pane-viewport-claim'

/** Which pane this is, and the transport it owns. */
export type PaneSessionBase = Pick<
  ConnectPanePtySession,
  'cacheKey' | 'disposed' | 'pane' | 'deps' | 'transport'
>

/** The whole hidden-output restore state machine; only its own installers take all of it. */
export type HiddenOutputRestore = HiddenOutputRestoreState &
  HiddenOutputRestoreDrain &
  HiddenOutputRestoreAbandon &
  HiddenOutputRestoreChunk &
  HiddenOutputFloodRepaint &
  HiddenOutputRestoreSnapshot &
  HiddenOutputRestoreRequestMembers &
  Pick<ConnectPanePtySession, 'hiddenOutputRestoreUnhideSeq'>

/** What output paths outside the restore need to know about it. */
export type HiddenRestoreProgress = Pick<
  ConnectPanePtySession,
  | 'hiddenOutputRestoreInFlight'
  | 'hiddenOutputRestoreNeeded'
  | 'hiddenOutputRestorePtyId'
  | 'hiddenOutputRestoreFreshSnapshotNeeded'
  | 'markHiddenOutputRestoreNeeded'
>

/** The last restored snapshot, so later chunks are neither repeated nor lost. */
export type RestoredSnapshotBaseline = Pick<
  ConnectPanePtySession,
  | 'restoredSnapshotBaselineSeq'
  | 'restoredSnapshotBaselinePtyId'
  | 'restoredSnapshotExpectedStartSeq'
  | 'restoredSnapshotDeliveryWindowStartSeq'
  | 'setRestoredSnapshotBaseline'
  | 'clearRestoredSnapshotBaseline'
>

/** Title, bell and agent-status facts, whichever side parsed them. */
export type PaneTerminalEvents = PaneAgentTitleLifecycle &
  RendererOwnedPaneStatus &
  Pick<ConnectPanePtySession, 'onTitleChange' | 'onBell'>

/** Pane measurement and the resize it sends to the PTY. */
export type PtySizing = PtyResizeForward &
  PtyResizeGeometry &
  ReadPaneSize &
  ForegroundGridDriftProbe &
  PaneViewportClaim

/** One attempt to connect this pane to a PTY that already runs. */
export type PaneAttachAttempt = Pick<
  ConnectPanePtySession,
  | 'mainStartAttach'
  | 'allowInitialIdleCacheSeed'
  | 'paneStartup'
  | 'transportStreamGeneration'
  | 'clearExitedPanePtyLayoutBinding'
  | 'buildColdRestoreAgentResumeStartup'
  | 'captureTransportOutputCallbacks'
  | 'settlePaneAttachAttempt'
  | 'reportError'
  | 'cols'
  | 'rows'
  | 'beginReattachLiveDataDeferral'
  | 'finishReattachLiveDataDeferral'
  | 'transportConnectInFlightSince'
  | 'handleReattachResult'
  | 'runtimeEnvironmentId'
  | 'settlePaneSerializerAfterReplay'
  | 'writeReplayData'
  | 'waitTeardowns'
  | 'mainPaneStartOnReveal'
  | 'shouldDeclareHiddenAtSpawn'
>

/** Whether the pane may start on its own, or waits for a user or another owner. */
export type PaneStartGate = Pick<
  ConnectPanePtySession,
  | 'runtimeEnvironmentId'
  | 'waitTeardowns'
  | 'executionHostId'
  | 'userRestart'
  | 'requestedPaneWake'
  | 'getSleepingRecordForPane'
>

/** Orders and deduplicates bytes on their way into xterm. */
export type PaneStreamAdmission = Pick<
  ConnectPanePtySession,
  | 'transportStreamGeneration'
  | 'streamPosition'
  | 'skippedQueryCarry'
  | 'admitStreamBytes'
  | 'writePtyOutputToXterm'
  | 'recordRendererOrderedSeq'
  | 'salvageRendererQueriesFromDiscardedRestoreData'
>

/** Paints a snapshot or replay into xterm. */
export type PaneSnapshotReplay = Pick<
  ConnectPanePtySession,
  | 'kittyKeyboardModes'
  | 'applySnapshotKittyKeyboardModes'
  | 'setRestoredSnapshotBaseline'
  | 'streamPosition'
  | 'recordRendererOrderedSeq'
  | 'isPaneOnAlternateScreen'
  | 'structuralReplayCoordinator'
  | 'suppressStructuralReplayPtyResize'
  | 'writeReplayData'
  | 'writeReplayEpilogue'
>

/** The agent running in the pane, and what the end of its turn resets. */
export type PaneAgentTurn = Pick<
  ConnectPanePtySession,
  | 'agentCompletionCoordinator'
  | 'getAuthoritativePaneAgent'
  | 'syncAgentTaskCompleteTrackingEnabled'
  | 'shouldSuppressTitleCompletionForFreshHook'
  | 'setFocusReportSuppressionForAgentCompletion'
  | 'queueAgentIdleTerminalModeReset'
  | 'clearSuppressedTitleSideEffects'
>

/** The startup command or prompt still to be delivered. */
export type PaneStartupDraft = Pick<
  ConnectPanePtySession,
  | 'paneStartup'
  | 'pendingStartupCommand'
  | 'startupDraftAgent'
  | 'startupDraftPrompt'
  | 'ownsStartupDraftPaste'
>

/** The PTY process the pane is bound to. */
export type PanePtyIdentity = Pick<
  ConnectPanePtySession,
  | 'bindActivePanePty'
  | 'activePanePtyBinding'
  | 'remotePtyIncarnationId'
  | 'noteBoundProcessIncarnation'
  | 'registerPaneSerializerFor'
>
