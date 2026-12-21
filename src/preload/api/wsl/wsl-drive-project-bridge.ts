import { ipcRenderer } from 'electron'
import type { agentsMdBinding } from '../../../shared/bots/bot-project-agents-md'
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
  /** After a `windows` conversion is saved: the opt-in `core.autocrlf` write; returns aligned repo ids. */
  alignLineEndings: (projectId: string) => Promise<string[]>
  /**
   * Each drive letter's known share (null: a local disk); `letters` not yet known are classified
   * without reading them, unless `knownOnly`, which answers from settled answers alone.
   */
  mappedDrives: (
    letters: readonly string[],
    options?: { knownOnly?: boolean }
  ) => Promise<{ letter: string; share: string | null }[]>
  /** Advisory for a bound bot's non-system drive. The host checks again on enable. */
  botDriveLocal: (botId: string, binding: ReturnType<typeof agentsMdBinding>) => Promise<boolean>
  /** Drops these repo ids from the queued "runs on Windows" notices, and only these. */
  ackRetiredNotices: (repoIds: readonly string[]) => Promise<void>
}

export const wslDriveProjectApi: WslDriveProjectApi = {
  preview: (projectId, target) => ipcRenderer.invoke('wslDriveProject:preview', projectId, target),
  convert: (request) => ipcRenderer.invoke('wslDriveProject:convert', request),
  repairWorktrees: (request) => ipcRenderer.invoke('wslDriveProject:repairWorktrees', request),
  alignLineEndings: (projectId) =>
    ipcRenderer.invoke('wslDriveProject:alignLineEndings', projectId),
  mappedDrives: (letters, options) =>
    ipcRenderer.invoke('wslDriveProject:mappedDrives', letters, options),
  botDriveLocal: (botId, binding) =>
    ipcRenderer.invoke('wslDriveProject:botDriveLocal', botId, binding),
  ackRetiredNotices: (repoIds) => ipcRenderer.invoke('wslDriveProject:ackRetiredNotices', repoIds)
}
