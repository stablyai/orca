import { ipcRenderer } from 'electron'
import type {
  WslDriveProjectConversionResult,
  WslDriveProjectPreview
} from '../../../shared/wsl-move/wsl-drive-project-types'
import type {
  WslDriveProjectWorktreeRepairRequest,
  WslWorktreeRepairResult
} from '../../../shared/wsl-move/wsl-worktree-repair-types'

/** Converting a WSL project on a Windows drive to Windows Git; main gates every call. */
export type WslDriveProjectApi = {
  preview: (projectId: string) => Promise<WslDriveProjectPreview>
  /** Checks again and prepares the repo; the caller saves the returned runtime preference. */
  convert: (request: {
    projectId: string
    alignLineEndings: boolean
  }) => Promise<WslDriveProjectConversionResult>
  /** Git for Windows repairs the worktrees WSL Git recorded; the caller checks again after. */
  repairWorktrees: (
    request: WslDriveProjectWorktreeRepairRequest
  ) => Promise<WslWorktreeRepairResult>
}

export const wslDriveProjectApi: WslDriveProjectApi = {
  preview: (projectId) => ipcRenderer.invoke('wslDriveProject:preview', projectId),
  convert: (request) => ipcRenderer.invoke('wslDriveProject:convert', request),
  repairWorktrees: (request) => ipcRenderer.invoke('wslDriveProject:repairWorktrees', request)
}
