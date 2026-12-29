import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useShallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  aiVaultSessionInScope,
  createAiVaultScopeCwdMatcher
} from '#shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSessionProject } from '#shared/ai-vault/session-display/ai-vault-session-filters'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { isThreadWorktree } from '#shared/folder-workspaces/thread-home-worktree'

/** Where the folders of threads without a project are kept, on each computer listed. */
function selectThreadRoots(state: Pick<AppState, 'folderWorkspaces'>): string[] {
  const threads = selectFolderWorkspaces(state)
    .map((folder) => getFolderWorkspaceWorktree(folder))
    .filter(isThreadWorktree)
  return [...new Set(threads.map(({ path }) => path.replace(/[\\/][^\\/]+$/, '')))]
}

/** Threads without a project each have a folder of their own, but are one group in the list. */
export function useNoProjectSessions(
  sessions: readonly AiVaultSession[],
  projects: ReadonlyMap<string, AiVaultSessionProject> | undefined
): ReadonlyMap<string, AiVaultSessionProject> | undefined {
  const t = useTranslate()
  const roots = useAppStoreFields(['folderWorkspaces'], useShallow(selectThreadRoots))
  return useMemo(() => {
    if (!projects || roots.length === 0) {
      return projects
    }
    const inThreadFolder = createAiVaultScopeCwdMatcher(roots)
    const noProject: AiVaultSessionProject = {
      kind: 'folder',
      key: 'folder:no-project',
      label: t('startPage.noProject', 'No project')
    }
    const grouped = new Map(projects)
    for (const session of sessions) {
      if (
        projects.get(session.id)?.kind === 'folder' &&
        aiVaultSessionInScope(inThreadFolder, session)
      ) {
        grouped.set(session.id, noProject)
      }
    }
    return grouped
  }, [projects, roots, sessions, t])
}
