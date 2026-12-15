import type {
  InstallReadiness,
  LinuxPackageInstallInstructions,
  QuitAndInstallAdmission,
  ReleaseBuildListResult,
  UpdateCheckOptions,
  UpdateStatus
} from '../../../shared/updater/update-status-types'
import type { ReleaseChannel } from '../../../shared/updater/release-channel'
import type {
  ReleaseNotesRequest,
  VersionReleaseNotes
} from '../../../shared/release-notes/release-notes-types'

export type UpdaterApi = {
  getVersion: () => Promise<string>
  getStatus: () => Promise<UpdateStatus>
  /** GitHub release notes for the range, newest first; empty offline without a cached copy. */
  getReleaseNotes: (request: ReleaseNotesRequest) => Promise<VersionReleaseNotes[]>
  check: (options?: UpdateCheckOptions) => Promise<void>
  download: () => Promise<void>
  quitAndInstall: () => Promise<QuitAndInstallAdmission>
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

  onStatus: (callback: (status: UpdateStatus) => void) => () => void
  onClearDismissal: (callback: () => void) => () => void
}
