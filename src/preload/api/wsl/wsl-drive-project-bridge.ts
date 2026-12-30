import { ipcRenderer } from 'electron'
import type {
  DistroWorktreeMoveNotice,
  DistroWorktreeMovePlan,
  DistroWorktreeMoveRequest,
  DistroWorktreeMoveResult
} from '#shared/wsl-move/distro-worktree-move-types'
import type {
  WslDriveProjectConversionResult,
  WslDriveProjectPreview,
  WslDriveProjectTarget
} from '../../../shared/wsl-move/wsl-drive-project-types'
import type {
  WslDriveProjectWorktreeRepairRequest,
  WslWorktreeRepairResult
} from '../../../shared/wsl-move/wsl-worktree-repair-types'

/** Converting a WSL project on a Windows drive to Windows Git or Windows; main gates every call. */
export type WslDriveProjectApi = {
  /** `target` defaults to `windows-git`. */
  preview: (projectId: string, target?: WslDriveProjectTarget) => Promise<WslDriveProjectPreview>
  /** Checks again and prepares the repo; the caller saves the returned runtime preference. */
  convert: (request: {
    projectId: string
    alignLineEndings: boolean
    target?: WslDriveProjectTarget
  }) => Promise<WslDriveProjectConversionResult>
  /** Git for Windows repairs the worktrees WSL Git recorded; the caller checks again after. */
  repairWorktrees: (
    request: WslDriveProjectWorktreeRepairRequest
  ) => Promise<WslWorktreeRepairResult>
  /**
   * Reads what the project has inside its distro. `startDistro` is a user's click; without it a
   * stopped distro is reported and stays stopped.
   */
  checkWorktreeMoves: (request: {
    projectId: string
    startDistro: boolean
  }) => Promise<DistroWorktreeMovePlan>
  /** The user's confirmed move; Orca restarts when it worked. */
  moveWorktrees: (request: DistroWorktreeMoveRequest) => Promise<DistroWorktreeMoveResult>
  worktreeMoveNotices: (projectId: string) => Promise<DistroWorktreeMoveNotice[]>
  dismissWorktreeMoveNotice: (migrationId: string) => Promise<void>
  /** After a `windows` conversion is saved: the opt-in `core.autocrlf` write; returns aligned repo ids. */
  alignLineEndings: (projectId: string) => Promise<string[]>
  /**
   * Each drive letter's known share (null: a local disk); `letters` not yet known are classified
   * without reading them, unless `knownOnly`, which answers from settled answers alone.
   */
  mappedDrives: (
    letters: readonly string[],
    options?: { knownOnly?: boolean; forReadLimit?: boolean }
  ) => Promise<{ letter: string; share: string | null }[]>
  /** Drops these repo ids from the queued "runs on Windows" notices, and only these. */
  ackRetiredNotices: (repoIds: readonly string[]) => Promise<void>
}

export const wslDriveProjectApi: WslDriveProjectApi = {
  preview: (projectId, target) => ipcRenderer.invoke('wslDriveProject:preview', projectId, target),
  convert: (request) => ipcRenderer.invoke('wslDriveProject:convert', request),
  repairWorktrees: (request) => ipcRenderer.invoke('wslDriveProject:repairWorktrees', request),
  checkWorktreeMoves: (request) =>
    ipcRenderer.invoke('wslDriveProject:checkWorktreeMoves', request),
  moveWorktrees: (request) => ipcRenderer.invoke('wslDriveProject:moveWorktrees', request),
  worktreeMoveNotices: (projectId) =>
    ipcRenderer.invoke('wslDriveProject:worktreeMoveNotices', projectId),
  dismissWorktreeMoveNotice: (migrationId) =>
    ipcRenderer.invoke('wslDriveProject:dismissWorktreeMoveNotice', migrationId),
  alignLineEndings: (projectId) =>
    ipcRenderer.invoke('wslDriveProject:alignLineEndings', projectId),
  mappedDrives: (letters, options) =>
    ipcRenderer.invoke('wslDriveProject:mappedDrives', letters, options),
  ackRetiredNotices: (repoIds) => ipcRenderer.invoke('wslDriveProject:ackRetiredNotices', repoIds)
}
