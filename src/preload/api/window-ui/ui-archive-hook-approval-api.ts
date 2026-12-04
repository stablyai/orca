import { ipcRenderer } from 'electron'
import type {
  ArchiveHookApproval,
  ArchiveHookApprovalRequest
} from '../../../shared/worktree/removal/archive-hook-decision'

export type ArchiveHookApprovalUiApi = {
  onArchiveHookApprovalRequest: (
    callback: (
      data: ArchiveHookApprovalRequest & { requestId: string; inspectionToken?: string }
    ) => void
  ) => () => void
  replyArchiveHookApproval: (reply: ArchiveHookApproval & { requestId: string }) => void
}

export const archiveHookApprovalUiApi = {
  onArchiveHookApprovalRequest: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: ArchiveHookApprovalRequest & { requestId: string; inspectionToken?: string }
    ) => callback(data)
    ipcRenderer.on('ui:archiveHookApprovalRequest', listener)
    return () => ipcRenderer.removeListener('ui:archiveHookApprovalRequest', listener)
  },
  replyArchiveHookApproval: (reply) => {
    ipcRenderer.send('ui:archiveHookApprovalReply', reply)
  }
} satisfies ArchiveHookApprovalUiApi
