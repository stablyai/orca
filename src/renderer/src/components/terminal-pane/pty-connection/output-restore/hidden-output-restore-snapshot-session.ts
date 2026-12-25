import type {
  PaneSnapshotReplay,
  PaneSessionBase,
  HiddenRestoreProgress
} from '../pane-session-field-groups'
import type { HiddenOutputRestoreSnapshot } from './hidden-output-restore-snapshot'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export type HiddenOutputRestoreSnapshotSession = PaneSessionBase &
  PaneSnapshotReplay &
  HiddenOutputRestoreSnapshot &
  HiddenRestoreProgress &
  Pick<
    ConnectPanePtySession,
    | 'writePtyOutputToXterm'
    | 'beforeTerminalOutputWrite'
    | 'hiddenOutputRestoreLatestDropEpisode'
    | 'hiddenOutputRestoreDisclosedGap'
    | 'requestRemoteProgramRedraw'
    | 'canUseMainBufferSnapshot'
    | 'hiddenOutputRestoreGeneration'
    | 'hiddenOutputSnapshotScrollRestore'
    | 'cancelSnapshotScrollRestore'
    | 'hiddenOutputRestoreReplayingSnapshot'
    | 'respondToDiscardedPixelSizeQueries'
    | 'hasLiveAgentReattachStatusOrTitleSignal'
    | 'hiddenRendererStateDirty'
    | 'isRendererPtyResizeAuthoritative'
    | 'scheduleReattachIdleAgentCursorReset'
  >
