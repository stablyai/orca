import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type {
  ArchivedWorktreeChatEntry,
  ArchivedWorktreeChatResumePreparationArgs,
  ArchivedWorktreeChatTranscriptReadArgs
} from '../../shared/archived-worktree-chats/archived-worktree-chat-types'
import {
  getArchivedWorktreeChatsFilePath,
  loadArchivedWorktreeChatsFromDisk,
  saveArchivedWorktreeChatsToDisk
} from '../archived-worktree-chats/archived-worktree-chats-storage'
import { readArchivedWorktreeChatTranscript } from '../archived-worktree-chats/archived-worktree-chat-transcript-reader'
import { prepareArchivedWorktreeChatResume } from '../archived-worktree-chats/archived-worktree-resume-bridge'

export function registerArchivedWorktreeChatHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('archivedWorktreeChats:load', () =>
    loadArchivedWorktreeChatsFromDisk(getArchivedWorktreeChatsFilePath(getProfileUserDataPath()))
  )

  ipc.handle(
    'archivedWorktreeChats:save',
    (_event, entries: readonly ArchivedWorktreeChatEntry[]) =>
      saveArchivedWorktreeChatsToDisk(
        getArchivedWorktreeChatsFilePath(getProfileUserDataPath()),
        Array.isArray(entries) ? entries : []
      )
  )

  ipc.handle(
    'archivedWorktreeChats:readTranscript',
    (_event, args: ArchivedWorktreeChatTranscriptReadArgs) =>
      readArchivedWorktreeChatTranscript(args, { userDataDir: getProfileUserDataPath() })
  )

  ipc.handle(
    'archivedWorktreeChats:prepareCrossDirectoryResume',
    (_event, args: ArchivedWorktreeChatResumePreparationArgs) =>
      prepareArchivedWorktreeChatResume(args)
  )
}
