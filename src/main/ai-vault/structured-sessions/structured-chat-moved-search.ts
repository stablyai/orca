// A moved chat's transcript still names its old folder, so a search scoped to its new project
// can't find it by folder. These rows let that search ask for it by id instead.
import type { AiVaultSearchNamedSession } from '../../../shared/ai-vault/search/ai-vault-search-title-match'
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
  const rows: MovedChatHistoryRow[] = []
  for (const chat of store.listConversations()) {
    // WSL rows name Linux paths a Windows scope never holds, as in Session History's listing.
    if (chat.movedAt === undefined || chat.location.wslDistro) {
      continue
    }
    const { workspaceId } = chat.location
    const folder = workspaceId.startsWith('folder:')
    if (folder) {
      folderPaths ??= getAiVaultSessionSources().getFolderWorkspacePathsById?.()
    }
    const cwd = resolveOrcaJournalRecordCwd(
      chat.launchDirectory ?? null,
      workspaceId,
      folder ? 'folder' : 'git-worktree',
      folderPaths
    )
    if (cwd) {
      rows.push(...historyRowsOfChats([chat]).map((row) => ({ ...row, cwd })))
    }
  }
  return rows
}
