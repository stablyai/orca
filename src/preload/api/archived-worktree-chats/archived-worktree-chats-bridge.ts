import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type {
  ArchivedWorktreeChatEntry,
  ArchivedWorktreeChatResumePreparationArgs,
  ArchivedWorktreeChatTranscriptReadArgs
} from '../../../shared/archived-worktree-chats/archived-worktree-chat-types'

export const archivedWorktreeChatsApi = {
  load: () => ipcRenderer.invoke('archivedWorktreeChats:load'),
  save: (entries: readonly ArchivedWorktreeChatEntry[]) =>
    ipcRenderer.invoke('archivedWorktreeChats:save', entries),
  readTranscript: (args: ArchivedWorktreeChatTranscriptReadArgs) =>
    ipcRenderer.invoke('archivedWorktreeChats:readTranscript', args),
  prepareCrossDirectoryResume: (args: ArchivedWorktreeChatResumePreparationArgs) =>
    ipcRenderer.invoke('archivedWorktreeChats:prepareCrossDirectoryResume', args)
} satisfies NonNullable<PreloadApi['archivedWorktreeChats']>
