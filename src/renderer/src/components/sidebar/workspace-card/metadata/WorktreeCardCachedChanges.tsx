import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'

export function countWorkspaceChangedFiles(entries: readonly GitStatusEntry[]): number {
  return new Set(entries.map(({ path }) => path)).size
}

export function WorktreeCardCachedChanges({
  worktree,
  repo
}: {
  worktree: Worktree
  repo?: Repo
}): React.JSX.Element | null {
  const t = useTranslate()
  const entries = useAppStoreFields(
    [
      'gitStatusByWorktree',
      'gitStatusOwnerByWorktree',
      'gitStatusReadErrorByWorktree',
      'gitStatusHugeByWorktree'
    ],
    (state) => {
      const id = worktree.id
      return !repo ||
        repo.kind === 'folder' ||
        !isRepoOnCatalogHost(repo) ||
        (worktree.hostId !== undefined && worktree.hostId !== LOCAL_EXECUTION_HOST_ID) ||
        worktree.runtimeOwnerEnvironmentId ||
        state.gitStatusOwnerByWorktree[id] !== LOCAL_EXECUTION_HOST_ID ||
        state.gitStatusReadErrorByWorktree[id] !== undefined ||
        state.gitStatusHugeByWorktree[id]
        ? undefined
        : state.gitStatusByWorktree[id]
    }
  )
  const count = useMemo(() => (entries ? countWorkspaceChangedFiles(entries) : 0), [entries])
  return count > 0 ? (
    <span className="shrink-0 text-2xs leading-none text-muted-foreground">
      {t('auto.components.editor.CombinedDiffViewer.changedFiles', '{{count}} changed files', {
        count,
        defaultValue_one: '{{count}} changed file'
      })}
    </span>
  ) : null
}
