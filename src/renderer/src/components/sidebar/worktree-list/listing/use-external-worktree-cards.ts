import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { Repo } from '#shared/repository/repo-types'
import { getExternalWorktreeNoticeFilterRepoIds } from './imported-worktrees-card-candidates'
import { useImportedWorktreesCard } from './use-imported-worktrees-card'
import { useNewExternalWorktreesInbox } from './use-new-external-worktrees-inbox'

export function useSidebarExternalWorktreeCards(args: {
  repos: readonly Repo[]
  visibleReposForRows: readonly Repo[]
  detectedWorktreesByRepo: AppState['detectedWorktreesByRepo']
  filterRepoIds: readonly string[]
}) {
  const { repos, visibleReposForRows, detectedWorktreesByRepo } = args
  const filterRepoIds = useMemo(
    () => getExternalWorktreeNoticeFilterRepoIds(args.filterRepoIds, repos),
    [args.filterRepoIds, repos]
  )
  const worktreeVisibilityDefaults = useAppStoreKey(
    'settings',
    (settings) => settings?.worktreeVisibilityDefaults
  )
  const visibilitySettings = useMemo(
    () => (worktreeVisibilityDefaults !== undefined ? { worktreeVisibilityDefaults } : null),
    [worktreeVisibilityDefaults]
  )
  const visibilityDefaultsByHost = useAppStoreKey('worktreeVisibilityDefaultsByHost')
  const inputs = {
    repos,
    visibleReposForRows,
    detectedWorktreesByRepo,
    filterRepoIds,
    visibilitySettings,
    visibilityDefaultsByHost
  }
  const importedCard = useImportedWorktreesCard(inputs)
  const inbox = useNewExternalWorktreesInbox(inputs)

  return { ...importedCard, ...inbox }
}
