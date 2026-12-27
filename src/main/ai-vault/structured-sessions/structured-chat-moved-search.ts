// A moved chat's transcript still names its old folder. These rows tell search the folder it is
// filed under now, so project scopes and path:/repo: follow the move.
import type { AiVaultSearchNamedSession } from '#shared/ai-vault/search/ai-vault-search-title-match'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getAiVaultSessionSources } from '../discovery/ai-vault-session-sources-registry'
import { resolveOrcaJournalRecordCwd } from '../scanners/orca-journal/orca-journal-sqlite-protocol'
import { historyRowsOfChats } from './structured-chat-name-search'

export type MovedChatHistoryRow = AiVaultSearchNamedSession & {
  /** The folder the chat is filed under now: its pinned folder, else its workspace root. */
  cwd: string
}

/** The history rows of every chat the user moved, each with the folder it now belongs to. */
export function historyRowsOfMovedChats(): MovedChatHistoryRow[] {
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store) {
    return []
  }
  let folderPaths: Readonly<Record<string, string>> | undefined
  let taskFolderRoots: Readonly<Record<string, string>> | undefined
  const rows: MovedChatHistoryRow[] = []
  for (const chat of store.listConversations()) {
    // A WSL launch folder is a Linux path no scope holds. A move clears it, so a moved WSL chat
    // resolves to its workspace's host path below, like any other chat.
    if (chat.movedAt === undefined || (chat.location.wslDistro && chat.launchDirectory)) {
      continue
    }
    const { workspaceId } = chat.location
    const folder = workspaceId.startsWith('folder:')
    if (folder) {
      folderPaths ??= getAiVaultSessionSources().getFolderWorkspacePathsById?.()
    } else {
      taskFolderRoots ??= getAiVaultSessionSources().getTaskFolderRootsByWorkspaceId?.()
    }
    const cwd = resolveOrcaJournalRecordCwd(
      chat.launchDirectory ?? null,
      workspaceId,
      folder ? 'folder' : 'git-worktree',
      folderPaths,
      taskFolderRoots
    )
    if (cwd) {
      // Every past conversation the chat owns moved with it, so a match only in one follows too.
      rows.push(
        ...historyRowsOfChats([chat], undefined, { everyPast: true }).map((row) => ({
          ...row,
          cwd
        }))
      )
    }
  }
  return rows
}
