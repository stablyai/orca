// A moved chat's transcript still names the folder it ran in. The chat's record (its pinned folder,
// else its workspace root) decides where Session History files it, as the row's workspace label does.
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getAiVaultSessionSources } from '../discovery/ai-vault-session-sources-registry'
import { resolveOrcaJournalRecordCwd } from '../scanners/orca-journal/orca-journal-sqlite-protocol'

/** The folder the chat's record pins, if any: a moved chat drops it, so the workspace root rules. */
export function ownedLaunchDirectory(sessionId: string): string | null {
  return getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.launchDirectory ?? null
}

type RowFolder = Pick<AiVaultSession, 'cwd' | 'cwdAliases'>

/** One lookup per listing: the chat's workspace root as the row's folder, when the row is outside it. */
export function createOwnedRowWorkspaceFolder(): (
  session: RowFolder,
  ownership: { workspaceId: string; wslDistro: string | null },
  launchDirectory: string | null
) => Required<RowFolder> | null {
  let folderPaths: Readonly<Record<string, string>> | undefined
  let taskFolderRoots: Readonly<Record<string, string>> | undefined
  return (session, { workspaceId, wslDistro }, launchDirectory) => {
    // WSL rows name Linux paths the workspace's Windows root never equals; they keep their own.
    if (wslDistro !== null || !session.cwd) {
      return null
    }
    const folder = workspaceId.startsWith('folder:')
    if (folder) {
      folderPaths ??= getAiVaultSessionSources().getFolderWorkspacePathsById?.()
    } else {
      taskFolderRoots ??= getAiVaultSessionSources().getTaskFolderRootsByWorkspaceId?.()
    }
    const root = resolveOrcaJournalRecordCwd(
      launchDirectory,
      workspaceId,
      folder ? 'folder' : 'git-worktree',
      folderPaths,
      taskFolderRoots
    )
    if (!root) {
      return null
    }
    const sameAsRoot = (path: string): boolean =>
      normalizeRuntimePathForComparison(path) === normalizeRuntimePathForComparison(root)
    if (sameAsRoot(session.cwd) || session.cwdAliases?.some(sameAsRoot)) {
      return null
    }
    // The old folder's aliases would keep it in the old scope.
    return { cwd: root, cwdAliases: [] }
  }
}
