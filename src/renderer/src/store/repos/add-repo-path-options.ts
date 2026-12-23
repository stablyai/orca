import type { WslHostWindowsDriveRefusal } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'

export type AddRepoPathOptions = {
  runtimeEnvironmentId?: string | null
  /** Overrides the host's basename naming for the new project. */
  displayName?: string
  /** The Add Project dialog shows a WSL host's Windows drive refusal inline; toasts above a modal cannot take clicks. */
  onWindowsDriveRefusal?: (refusal: WslHostWindowsDriveRefusal) => void
  /** The user chose an agents-only folder on a WSL host's Windows drive; only a folder add sends it. */
  allowWindowsDrive?: boolean
  /** Opening a project already in the catalog (e.g. an existing folder as a workspace) must not reset its saved Orca hook approvals. */
  preserveExistingHookTrust?: boolean
}
