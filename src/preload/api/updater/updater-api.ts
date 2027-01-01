import type {
  InstallReadiness,
  LinuxPackageInstallInstructions,
  QuitAndInstallAdmission,
  ReleaseBuildListResult,
  UpdateCheckOptions,
  UpdateStatus
} from '#shared/updater/update-status-types'
import type { KeepChangesAction, KeepChangesSnapshot } from '#shared/updater/keep-changes-update'
import type { ReleaseChannel } from '#shared/updater/release-channel'

export type UpdaterApi = {
  getVersion: () => Promise<string>
  getStatus: () => Promise<UpdateStatus>
  check: (options?: UpdateCheckOptions) => Promise<void>
  /** A self-built app shows its update card instead. */
  download: () => Promise<void>
  /** Packaged from source on macOS, so no official release can replace it. */
  isSelfBuilt: () => Promise<boolean>
  /** `afterDownload` waits when the restart would cut running work. */
  quitAndInstall: (options?: { afterDownload: true }) => Promise<QuitAndInstallAdmission>
  /** Desktop-only. Read-only preview of a manual restart for `expectedVersion`. */
  getInstallReadiness: (expectedVersion?: string) => Promise<InstallReadiness>
  dismissNudge: () => Promise<void>
  dismissAvailableUpdate: () => Promise<void>
  snoozeRequiredUpdate: () => Promise<void>
  /** Desktop-only. Rejects unless the current status carries `linux-package-install` recovery. */
  getLinuxPackageInstallInstructions: () => Promise<LinuxPackageInstallInstructions>
  /** Desktop-only. Reveals the revalidated cached package in the native file manager. */
  showLinuxPackage: () => Promise<void>
  /** Use force to bypass the cache only for an explicit refresh. */
  listBuilds: (
    channel: ReleaseChannel,
    options?: { force?: boolean }
  ) => Promise<ReleaseBuildListResult>

  /** Self-built apps on Apple silicon only; the snapshot is null everywhere else. */
  keepChanges: {
    get: () => Promise<KeepChangesSnapshot | null>
    act: (action: KeepChangesAction) => Promise<void>
    onChange: (callback: (snapshot: KeepChangesSnapshot) => void) => () => void
  }

  onStatus: (callback: (status: UpdateStatus) => void) => () => void
  onClearDismissal: (callback: () => void) => () => void
}
