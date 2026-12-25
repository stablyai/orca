import type { PtyReplayDataMeta } from '../pty-transport/pty-transport-types'
import type {
  ColdRestoreAgentResumeStartup,
  PendingStartupCommand,
  FreshSpawnOptions
} from './startup/fresh-spawn-types'
import type { IDisposable } from '@xterm/xterm'
import type { ForegroundImmediateBudget } from './output/foreground-output-budgets'
import type { Mode2031ReplyScanState } from '../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'

type PendingReplayData = PtyReplayDataMeta & {
  data: string
  ptyId: string | null
  generation: number
  streamGeneration: number
}

export type DeferredColdRestoreAndSnapshot = {
  startupInjectTimer: ReturnType<typeof setTimeout> | null
  applyColdRestoreAgentResumeStartup: (startup: ColdRestoreAgentResumeStartup | null) => boolean
  pendingStartupCommand: PendingStartupCommand | null
  keepResumeRecordAfterColdRestoreSpawn: (startup: ColdRestoreAgentResumeStartup | null) => void
  mergeStartupEnvWithPaneIdentity: (
    env: Record<string, string> | undefined
  ) => Record<string, string> | undefined
  spawnColdRestoreAgentResume: (
    startup?: ColdRestoreAgentResumeStartup | null,
    options?: FreshSpawnOptions,
    automatic?: boolean
  ) => Promise<string | null>
  startFreshColdRestoreAgentResume: (
    startup?: ColdRestoreAgentResumeStartup | null,
    options?: FreshSpawnOptions
  ) => Promise<string | null>
  wakeHibernatedAgentPane: (() => Promise<string | null>) | null
  schedulePendingStartupCommandDelivery: () => void
  freshSpawnFollowResetDisposables: IDisposable[]
  cancelFreshSpawnFollowReset: () => void
  replayDataCallback: (data: string, meta?: PtyReplayDataMeta, streamGeneration?: number) => void
  pendingReplayData: PendingReplayData | null
  replayPayloadGeneration: number
  setRestoredSnapshotBaseline: (
    ptyId: string,
    snapshot: { seq?: number; pendingDeliveryStartSeq?: number },
    paintsContent: boolean
  ) => void
  clearRestoredSnapshotBaseline: () => void
  foregroundImmediateBudget: ForegroundImmediateBudget
  mode2031ReplyScanState: Mode2031ReplyScanState
  shouldSnapshotHiddenCodexOutput: boolean
  hiddenRendererStateDirty: boolean
}
