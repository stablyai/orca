import type {
  ArchivedWorktreeChatEntry,
  ArchivedWorktreeChatResumePreparationArgs,
  ArchivedWorktreeChatResumePreparationResult,
  ArchivedWorktreeChatStoreSnapshot,
  ArchivedWorktreeChatTranscriptReadArgs,
  ArchivedWorktreeChatTranscriptReadResult
} from '../../../shared/archived-worktree-chats/archived-worktree-chat-types'

export type ArchivedWorktreeChatsApi = {
  load: () => Promise<ArchivedWorktreeChatStoreSnapshot>
  save: (
    entries: readonly ArchivedWorktreeChatEntry[]
  ) => Promise<ArchivedWorktreeChatStoreSnapshot>
  readTranscript: (
    args: ArchivedWorktreeChatTranscriptReadArgs
  ) => Promise<ArchivedWorktreeChatTranscriptReadResult>
  prepareCrossDirectoryResume: (
    args: ArchivedWorktreeChatResumePreparationArgs
  ) => Promise<ArchivedWorktreeChatResumePreparationResult>
}
