import type { UpdateInfo } from 'electron-updater'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import type { ReleaseChannel } from '../../../shared/updater/release-channel'
import type { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'
import type { TeamUpdatePolicy } from '../releases/updater-release-policy'
import type { OneHopFeedResolution } from './feed'
import type { FinishingUpdateWindowHandle } from './finishing-window'
import type {
  OneHopSkipReason,
  WindowsBridgeOneHopOutcome,
  WindowsBridgeOneHopState
} from './trigger'

export type OneHopCancellationToken = {
  cancel: () => void
  cancelled?: boolean
}

export type OneHopCheckResult = {
  isUpdateAvailable?: boolean
  updateInfo?: UpdateInfo
  cancellationToken?: OneHopCancellationToken
}

export type OneHopAutoUpdater = {
  autoDownload: boolean
  allowDowngrade: boolean
  disableDifferentialDownload: boolean
  autoInstallOnAppQuit: boolean
  autoRunAppAfterInstall: boolean
  allowPrerelease: boolean
  logger: unknown
  setInstallDirectory?: (installDirectory: string) => void
  setFeedURL: (options: ReturnType<typeof getGenericUpdateFeedOptions>) => void
  checkForUpdates: () => Promise<OneHopCheckResult | null>
  downloadUpdate: (cancellationToken?: OneHopCancellationToken) => Promise<string[]>
  quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void
  subscribeDownloadProgress: (listener: (percent: number) => void) => () => void
  subscribeError: (listener: (error: unknown) => void) => () => void
  subscribeProxyLogin?: () => () => void
}

export type OneHopRunResult =
  | { action: 'installing'; targetVersion: string }
  | {
      action: 'continue'
      reason: OneHopSkipReason | WindowsBridgeOneHopOutcome | 'state-write-failed'
    }

export type OneHopRunnerDeps = {
  enabled: boolean
  platform: NodeJS.Platform
  arch: string
  isPackaged: boolean
  isServeMode: boolean
  isOrcadSidecar: boolean
  currentVersion: string
  originVersion: string | null
  teamPolicy?: TeamUpdatePolicy
  automaticUpdateMode: AutomaticUpdateMode
  releaseChannelOverride: ReleaseChannel | null
  updateDelayDays: number
  readState: () => WindowsBridgeOneHopState | null | Promise<WindowsBridgeOneHopState | null>
  writeState: (state: WindowsBridgeOneHopState) => boolean | Promise<boolean>
  prepareProxy: () => Promise<void>
  resolveFeed: (params: {
    currentVersion: string
    teamPolicy?: TeamUpdatePolicy
    releaseChannelOverride: ReleaseChannel | null
    updateDelayDays: number
    signal: AbortSignal
  }) => Promise<OneHopFeedResolution>
  loadAutoUpdater: () => OneHopAutoUpdater
  createUpdaterLogger: () => unknown
  resolveInstallDirectory: () => string | undefined | Promise<string | undefined>
  createFinishingWindow: () => FinishingUpdateWindowHandle
  setStartupUpdateInstallInProgress: (active: boolean) => void
  armExitWatchdog: () => void
  disarmExitWatchdog: () => void
  subscribeBeforeQuit: (listener: () => void) => () => void
  recordLifecycle?: (
    event: string,
    data?: Record<string, string | number | boolean | null>,
    options?: { level?: 'info' | 'warn' | 'error'; message?: string }
  ) => void
  validateUpdateInfo?: (info: UpdateInfo, currentVersion: string) => string | null
  now?: () => number
  bridgeFloor?: string
  maxAttempts?: number
  timeoutMs?: number
  checkWindowDelayMs?: number
  installHandoffTimeoutMs?: number
}
