import type { FreshSpawnStartSession } from './spawn/fresh-spawn-start-session'
import type { HiddenOutputRestoreState } from './output-restore/hidden-output-restore-state'
import type { ReplayDataDrainSession } from './output/replay-data-drain'
import type { TransportOutputCallbacksSession } from './lifecycle/transport-output-callbacks'
import type { DeferredColdRestoreAndSnapshot } from './deferred-cold-restore-and-snapshot-members'
import type { FreshSpawnFollowResetSession } from './output/fresh-spawn-follow-reset'
import type { DeferHiddenAgentResumeSession } from './spawn/hidden-agent-resume-deferral'
import type { MainResumedSleepPaneSession } from './spawn/main-resumed-sleep-pane'
import type { RendererOrderedSequence } from './output/renderer-ordered-sequence'
import type { ConnectPanePtySession } from './connect-pane-pty-session'

export type DeferredColdRestoreSession = FreshSpawnStartSession &
  HiddenOutputRestoreState &
  ReplayDataDrainSession &
  TransportOutputCallbacksSession &
  DeferredColdRestoreAndSnapshot &
  FreshSpawnFollowResetSession &
  DeferHiddenAgentResumeSession &
  MainResumedSleepPaneSession &
  RendererOrderedSequence &
  Pick<
    ConnectPanePtySession,
    | 'shouldDeliverStartupViaTerminalPaste'
    | 'savedStartupLaunchRegistration'
    | 'clearSleepingRecordProviderDuplicates'
    | 'paneIdentityEnv'
    | 'isNativeWindowsConpty'
    | 'armStartupDraftReadinessObservation'
    | 'releaseUnattemptedStartupDraftPasteDelivery'
    | 'foregroundRewriteChunkEndedWithCarriageReturn'
    | 'foregroundRewriteCsiScanTail'
    | 'hiddenStartupRendererQueryPending'
    | 'inputModeOwnerIncarnationId'
    | 'hiddenOutputRestoreUnhideSeq'
  >
