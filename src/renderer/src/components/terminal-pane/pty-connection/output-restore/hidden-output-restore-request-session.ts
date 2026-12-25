import type { HiddenOutputRestore, PaneSessionBase } from '../pane-session-field-groups'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export type HiddenOutputRestoreRequestSession = PaneSessionBase &
  HiddenOutputRestore &
  Pick<
    ConnectPanePtySession,
    | 'terminalRecoveryGeneration'
    | 'terminalRecoveryInstance'
    | 'canUseHiddenOutputSnapshot'
    | 'isActiveSplitPane'
    | 'serializeHiddenOutputSnapshot'
    | 'noteHiddenOutputRestoreFloodBackpressure'
    | 'setRestoredSnapshotBaseline'
    | 'syncHiddenRendererPtyDelivery'
  >
