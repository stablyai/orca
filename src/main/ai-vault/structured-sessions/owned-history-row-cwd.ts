// A moved chat's transcript still names the folder it ran in. The chat's recorded workspace decides
// where Session History files it, as the row's workspace label already does.
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { createAiVaultScopeCwdMatcher } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { getAiVaultSessionSources } from '../discovery/ai-vault-session-sources-registry'
import { resolveOrcaJournalRecordCwd } from '../scanners/orca-journal/orca-journal-sqlite-protocol'

type RowFolder = Pick<AiVaultSession, 'cwd' | 'cwdAliases'>

/** One lookup per listing: the chat's workspace root as the row's folder, when the row is outside it. */
export function createOwnedRowWorkspaceFolder(): (
  session: RowFolder,
  ownership: { workspaceId: string; wslDistro: string | null }
) => Required<RowFolder> | null {
  let folderPaths: Readonly<Record<string, string>> | undefined
  return (session, { workspaceId, wslDistro }) => {
    // WSL rows name Linux paths the workspace's Windows root never equals; they keep their own.
    if (wslDistro !== null || !session.cwd) {
      return null
    }
    const folder = workspaceId.startsWith('folder:')
    if (folder) {
      folderPaths ??= getAiVaultSessionSources().getFolderWorkspacePathsById?.()
    }
    const root = resolveOrcaJournalRecordCwd(
      null,
      workspaceId,
      folder ? 'folder' : 'git-worktree',
      folderPaths
    )
    if (!root) {
      return null
    }
    const inside = createAiVaultScopeCwdMatcher([root])
    if (inside(session.cwd) || session.cwdAliases?.some((alias) => inside(alias))) {
      return null
    }
    // The old folder's aliases would keep it in the old scope.
    return { cwd: root, cwdAliases: [] }
  }
}
