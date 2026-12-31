import type { WslHostWindowsDriveRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'

export type AddRepoPathOptions = {
  /** Return a folder to the caller without activating its synthetic workspace. */
  activateFolder?: boolean
  onNonGitFolder?: (data: {
    folderPath: string
    runtimeEnvironmentId?: string
    displayName?: string
  }) => void
  runtimeEnvironmentId?: string | null
  /** Overrides the host's basename naming for the new project. */
  displayName?: string
  /** The Add Project dialog shows a WSL host's Windows drive refusal inline; toasts above a modal cannot take clicks. */
  onWindowsDriveRefusal?: (refusal: WslHostWindowsDriveRefusal) => void
  /** The user chose an agents-only folder on a WSL host's Windows drive; only a folder add sends it. */
  allowWindowsDrive?: boolean
  /** Not the user's add: a new repo stays out of the sidebar, and nothing is announced. */
  hidden?: boolean
  /** Called only when this machine confirms the add created the project, not returned a saved one. */
  onProjectCreated?: () => void
}
