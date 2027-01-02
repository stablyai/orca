import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useShallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  aiVaultSessionInScope,
  createAiVaultScopeCwdMatcher
} from '#shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSessionProject } from '#shared/ai-vault/session-display/ai-vault-session-filters'
import { groupedBy } from '#shared/collections/grouped-by'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { isThreadWorktree } from '#shared/folder-workspaces/thread-home-worktree'

// Host IDs percent-encode it, so the first one always ends the host.
const HOST_SEPARATOR = '|'
const NO_ROOTS: string[] = []
// The Claude desktop app makes one of these for each session started without a folder.
const CLAUDE_SCRATCH_FOLDER = /[\\/]Claude[\\/]scratch-workspaces[\\/]/

/** The folder that holds the threads without a project, prefixed with the computer it is on. */
function selectThreadRoots(state: Pick<AppState, 'folderWorkspaces'>): string[] {
  const threads = selectFolderWorkspaces(state)
    .map((folder) => getFolderWorkspaceWorktree(folder))
    .filter(isThreadWorktree)
  return [
    ...new Set(
      threads.map(
        ({ hostId, path }) => `${hostId}${HOST_SEPARATOR}${path.replace(/[\\/][^\\/]+$/, '')}`
      )
    )
  ]
}

function threadFolderMatchersByHost(
  roots: readonly string[]
): Map<string, ReturnType<typeof createAiVaultScopeCwdMatcher>> {
  const rootsByHost = groupedBy(roots, (root) => root.slice(0, root.indexOf(HOST_SEPARATOR)))
  return new Map(
    [...rootsByHost].map(([hostId, hostRoots]) => [
      hostId,
      createAiVaultScopeCwdMatcher(hostRoots.map((root) => root.slice(hostId.length + 1)))
    ])
  )
}

/** Orca threads and Claude app sessions without a project each have a folder of their own, but are
 *  one group in the list. */
export function useNoProjectSessions(
  enabled: boolean,
  sessions: readonly AiVaultSession[],
  projects: ReadonlyMap<string, AiVaultSessionProject> | undefined
): ReadonlyMap<string, AiVaultSessionProject> | undefined {
  const t = useTranslate()
  const roots = useAppStoreFieldsWhen(
    enabled,
    ['folderWorkspaces'],
    useShallow(selectThreadRoots),
    NO_ROOTS
  )
  return useMemo(() => {
    if (!enabled || !projects) {
      return projects
    }
    const inThreadFolderByHost = threadFolderMatchersByHost(roots)
    const noProject: AiVaultSessionProject = {
      kind: 'folder',
      key: 'folder:no-project',
      label: t('startPage.noProject', 'No project')
    }
    const grouped = new Map(projects)
    for (const session of sessions) {
      const inThreadFolder = inThreadFolderByHost.get(session.executionHostId)
      if (
        projects.get(session.id)?.kind === 'folder' &&
        (CLAUDE_SCRATCH_FOLDER.test(session.cwd ?? '') ||
          (inThreadFolder && aiVaultSessionInScope(inThreadFolder, session)))
      ) {
        grouped.set(session.id, noProject)
      }
    }
    return grouped
  }, [enabled, projects, roots, sessions, t])
}
