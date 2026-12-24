import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyConnectionDeps } from './pty-connection-deps'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import type { InterruptedLineGuard } from '../input/terminal-input-quarantine'
import type { TerminalIdleCursorReset } from '../emulation/terminal-idle-cursor-reset'
import type { TerminalStreamPosition } from '../pty-transport/delivery/terminal-stream-position'
import type { PtyDataMeta } from '../pty-transport/delivery/pty-dispatcher'
import type { PanePredictiveEchoController } from './predictive-echo/pane-predictive-echo-controller'
import type { HasPty } from './lifecycle/terminal-dead-session-reconcile'
import type { registerTerminalPaneRecoveryInstance } from '../render-health/recovery/terminal-pane-recovery'
import type { TerminalStructuralReplayCoordinator } from '@/lib/pane-manager/terminal-replay/terminal-structural-replay-coordinator'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { createPaneWindowsPtyModel } from './geometry/pane-windows-pty-model'
import type { TerminalKittyKeyboardModeTracker } from '../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { TerminalPaneOwnerContext } from '../host-state/terminal-pane-owner-context'
import type { PtyPaneStartup } from './startup/pty-pane-startup'
import type { CommandCodeOutputStatus } from './agent-identity/command-code-output-status'
import type { CommandCodePaneStatus } from './agent-identity/command-code-pane-status'
import type { CommandInferredPaneAgent } from './agent-identity/command-inferred-pane-agent-members'
import type { InterruptInputIntent } from './agent-identity/interrupt-input-intent'
import type { PaneAgentCompletion } from './agent-identity/pane-agent-completion'
import type { PaneAgentIdentity } from './agent-identity/pane-agent-identity-members'
import type { PaneAgentStatusRouting } from './agent-identity/pane-agent-status-routing'
import type { PaneAgentTitleLifecycle } from './agent-identity/pane-agent-title-lifecycle'
import type { PaneTitleObservation } from './agent-identity/pane-title-observation'
import type { RendererOwnedPaneStatus } from './agent-identity/renderer-owned-pane-status'
import type { ShellCommandInference } from './agent-identity/shell-command-inference'
import type { MainPaneAttachMiss } from './attach/main-pane-attach-miss'
import type { MainPaneAttach } from './attach/main-pane-attach'
import type { DeferredColdRestoreAndSnapshot } from './deferred-cold-restore-and-snapshot-members'
import type { NativeWindowsPanePolicy } from './emulation/native-windows-pane-policy'
import type { PaneCapabilityReplies } from './emulation/pane-capability-replies'
import type { PaneMode2031State } from './emulation/pane-mode-2031-state'
import type { SnapshotKittyKeyboardModes } from './emulation/snapshot-kitty-keyboard-modes'
import type { ForegroundGridDriftProbe } from './geometry/foreground-grid-drift-probe'
import type { PanePtyFitBinding } from './geometry/pane-pty-fit-binding'
import type { PaneViewportClaim } from './geometry/pane-viewport-claim'
import type { PtyResizeForward } from './geometry/pty-resize-forward'
import type { PtyResizeGeometry } from './geometry/pty-resize-geometry'
import type { ReadPaneSize } from './geometry/read-pane-size'
import type { RemoteProgramRedraw } from './geometry/remote-program-redraw'
import type { PaneProjectRuntime } from './host-ownership/pane-project-runtime'
import type { PaneTransportBootstrap } from './host-ownership/pane-transport-bootstrap'
import type { PtyKittyFileReader } from './host-ownership/pty-kitty-file-reader'
import type { PtyInputForward } from './input/pty-input-forward'
import type { TerminalInputActivity } from './input/terminal-input-activity'
import type { TerminalKeydownIntent } from './input/terminal-keydown-intent'
import type { ActivePanePtyBinding } from './lifecycle/active-pane-pty-binding'
import type { HibernatedPaneWake } from './lifecycle/hibernated-pane-wake'
import type { PanePtyExit } from './lifecycle/pane-pty-exit'
import type { PtyInputRecovery } from './lifecycle/pty-input-recovery'
import type { TransportOutputCallbacks } from './lifecycle/transport-output-callbacks'
import type { AgentTaskCompleteNotify } from './notifications/agent-task-complete-notify'
import type { SessionRestoredBannerAdmission } from './notifications/session-restored-banner-admission'
import type { TerminalBellCompletionArbitration } from './notifications/terminal-bell-completion-arbitration'
import type { HiddenOutputFloodRepaint } from './output-restore/hidden-output-flood-repaint'
import type { HiddenOutputRestoreAbandon } from './output-restore/hidden-output-restore-abandon'
import type { HiddenOutputRestoreChunk } from './output-restore/hidden-output-restore-chunk'
import type { HiddenOutputRestoreDrain } from './output-restore/hidden-output-restore-drain'
import type { HiddenOutputRestoreRequestMembers } from './output-restore/hidden-output-restore-request-members'
import type { HiddenOutputRestoreSnapshot } from './output-restore/hidden-output-restore-snapshot'
import type { HiddenOutputRestoreState } from './output-restore/hidden-output-restore-state'
import type { HiddenOutputSnapshotSerialize } from './output-restore/hidden-output-snapshot-serialize'
import type { ParkRevealSnapshotVerdictMembers } from './output-restore/park-reveal-snapshot-verdict'
import type { ForegroundOutputRefresh } from './output/foreground-output-refresh'
import type { FreshSpawnFollowReset } from './output/fresh-spawn-follow-reset'
import type { HiddenGraphicsDelivery } from './output/hidden-graphics-delivery'
import type { HiddenStartupRendererQueryWrite } from './output/hidden-startup-renderer-query-write'
import type { LiveDataCallback } from './output/live-data-callback'
import type { LiveTerminalBuffer } from './output/live-terminal-buffer'
import type { ModelRestoreNeededSubscription } from './output/model-restore-needed-subscription'
import type { PaneSideEffectFacts } from './output/pane-side-effect-facts'
import type { ReattachLiveDataDeferral } from './output/reattach-live-data-deferral'
import type { RendererOrderedSequence } from './output/renderer-ordered-sequence'
import type { ReplacedProcessInputModes } from './output/replaced-process-input-modes'
import type { ReplayDataDrain } from './output/replay-data-drain'
import type { WritePtyOutputToXterm } from './output/write-pty-output-to-xterm'
import type { PaneConnectionContext } from './pane-connection-context'
import type { ReattachResultHandler } from './reattach/reattach-result-handler-members'
import type { RunDeferredConnect } from './run-deferred-connect'
import type { PaneSerializerReadiness } from './serialization/pane-serializer-readiness'
import type { PaneSerializerRegister } from './serialization/pane-serializer-register'
import type { FreshSpawnStart } from './spawn/fresh-spawn-start-members'
import type { HiddenAgentResumeDeferral } from './spawn/hidden-agent-resume-deferral'
import type { HiddenStartupDelivery } from './spawn/hidden-startup-delivery'
import type { MainStartsPane } from './spawn/main-starts-pane'
import type { RestartReplacementOnShow } from './spawn/restart-replacement-on-show'
import type { SpawnDeferredSleep } from './spawn/spawn-deferred-sleep'
import type { AgentPreReadyTypedDraft } from './startup/agent-pre-ready-typed-draft'
import type { ColdRestoreResumeStartup } from './startup/cold-restore-resume-startup'
import type { InitialAgentStatus } from './startup/initial-agent-status'
import type { MainLaunchStatusSeed } from './startup/main-launch-status-seed'
import type { SavedResumeStartupCancellation } from './startup/saved-resume-startup-cancellation'
import type { SleepingRecordAccess } from './startup/sleeping-record-access'
import type { StartupDraftPaste } from './startup/startup-draft-paste'
import type { TerminalLaunchInputAttemptMembers } from './startup/terminal-launch-input-attempt'

type PaneSessionCore = {
  cacheKey: string
  disposed: boolean
  waitTeardowns: (() => void)[]
  pane: ManagedPane
  manager: PaneManager
  deps: PtyConnectionDeps
  transport: PtyTransport
  interruptedLine: InterruptedLineGuard
  hiddenOutputRestoreUnhideSeq: number | null
  idleCursorReset: TerminalIdleCursorReset
  streamPosition: TerminalStreamPosition
  /** A partial query split across consecutive skipped deliveries, and the seq it continues at. */
  skippedQueryCarry: { ptyId: string; endSeq: number | undefined; pending: string } | null
  /** Admit app bytes (a delivered chunk or a suffix of it) at xterm's stream position; null skips them. */
  admitStreamBytes: (
    data: string,
    delivered: Pick<PtyDataMeta, 'seq' | 'rawLength' | 'midEscape'> & {
      data: string
    },
    /** The caller (a restore drain) repairs or has already disclosed what it skips. */
    options?: { repairsOwnSkips?: boolean }
  ) => string | null
  admitRecoveryBytes: (data: string) => string
  predictiveEcho?: PanePredictiveEchoController
  reconcileIfSessionMissing: (hasPty: HasPty, livenessRequestedAt?: number) => void
  shiftEnterReconfirmTimer: ReturnType<typeof setTimeout> | null
  shouldRefreshForegroundSynchronously: () => boolean
  tabGeneration: number
  terminalRecoveryGeneration: number
  terminalRecoveryInstance: ReturnType<typeof registerTerminalPaneRecoveryInstance>
  structuralReplayCoordinator: TerminalStructuralReplayCoordinator
  setFocusReportSuppressionForAgentCompletion: (
    title: string | undefined,
    agentType: AgentType | undefined
  ) => void
  claimPendingReplacedPtyId: () => string | null
  allowInitialIdleCacheSeed: boolean
  windowsPtyModel: ReturnType<typeof createPaneWindowsPtyModel>
  kittyKeyboardModes: TerminalKittyKeyboardModeTracker
  shellOverride: NonNullable<TerminalPaneOwnerContext['tab']>['shellOverride']
  executionHostId: TerminalPaneOwnerContext['executionHostId']
  mainSideEffectAuthority: boolean
  hiddenDeliveryGateActive: boolean
  isHiddenDeliveryGateManagedPty: (ptyId: string | null) => ptyId is string
  shouldDeliverStartupViaTerminalPaste: boolean
  hadExistingPaneTransportAtConnect: boolean
  syncPanePtyLayoutBinding: (ptyId: string | null) => void
  clearExitedPanePtyLayoutBinding: (exitedPtyId: string) => void
  authoritativeReattachGeneration: number
  userRestart: boolean
  mountFollowsTerminalPark: boolean
  hasReceivedPtyOutput: boolean
  queueAgentIdleTerminalModeReset: () => void
  paneStartup: PtyPaneStartup
  pendingReplacedPtyId: string | null
  transportStreamGeneration: number
}

// Extracted installers share the closure’s mutable bindings through this bag without changing call order.
export type ConnectPanePtySession = PaneSessionCore &
  CommandCodeOutputStatus &
  CommandCodePaneStatus &
  CommandInferredPaneAgent &
  InterruptInputIntent &
  PaneAgentCompletion &
  PaneAgentIdentity &
  PaneAgentStatusRouting &
  PaneAgentTitleLifecycle &
  PaneTitleObservation &
  RendererOwnedPaneStatus &
  ShellCommandInference &
  MainPaneAttachMiss &
  MainPaneAttach &
  DeferredColdRestoreAndSnapshot &
  NativeWindowsPanePolicy &
  PaneCapabilityReplies &
  PaneMode2031State &
  SnapshotKittyKeyboardModes &
  ForegroundGridDriftProbe &
  PanePtyFitBinding &
  PaneViewportClaim &
  PtyResizeForward &
  PtyResizeGeometry &
  ReadPaneSize &
  RemoteProgramRedraw &
  PaneProjectRuntime &
  PaneTransportBootstrap &
  PtyKittyFileReader &
  PtyInputForward &
  TerminalInputActivity &
  TerminalKeydownIntent &
  ActivePanePtyBinding &
  HibernatedPaneWake &
  PanePtyExit &
  PtyInputRecovery &
  TransportOutputCallbacks &
  AgentTaskCompleteNotify &
  SessionRestoredBannerAdmission &
  TerminalBellCompletionArbitration &
  HiddenOutputFloodRepaint &
  HiddenOutputRestoreAbandon &
  HiddenOutputRestoreChunk &
  HiddenOutputRestoreDrain &
  HiddenOutputRestoreRequestMembers &
  HiddenOutputRestoreSnapshot &
  HiddenOutputRestoreState &
  HiddenOutputSnapshotSerialize &
  ParkRevealSnapshotVerdictMembers &
  ForegroundOutputRefresh &
  FreshSpawnFollowReset &
  HiddenGraphicsDelivery &
  HiddenStartupRendererQueryWrite &
  LiveDataCallback &
  LiveTerminalBuffer &
  ModelRestoreNeededSubscription &
  PaneSideEffectFacts &
  ReattachLiveDataDeferral &
  RendererOrderedSequence &
  ReplacedProcessInputModes &
  ReplayDataDrain &
  WritePtyOutputToXterm &
  PaneConnectionContext &
  ReattachResultHandler &
  RunDeferredConnect &
  PaneSerializerReadiness &
  PaneSerializerRegister &
  FreshSpawnStart &
  HiddenAgentResumeDeferral &
  HiddenStartupDelivery &
  MainStartsPane &
  RestartReplacementOnShow &
  SpawnDeferredSleep &
  AgentPreReadyTypedDraft &
  ColdRestoreResumeStartup &
  InitialAgentStatus &
  MainLaunchStatusSeed &
  SavedResumeStartupCancellation &
  SleepingRecordAccess &
  StartupDraftPaste &
  TerminalLaunchInputAttemptMembers
