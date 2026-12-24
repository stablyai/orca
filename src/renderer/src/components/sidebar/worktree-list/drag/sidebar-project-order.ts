import { createContext, startTransition, useCallback, useMemo, useOptimistic } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { isSameRepoRow } from '@/store/repos/repo-host-identity'
import type { RepoSlice } from '@/store/repos/repo-state'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { EMPTY_PROJECT_GROUPS } from '../viewport/viewport-props'
import { planRootProjectDrop, type RootProjectDrop } from './root-project-order-commit'
import {
  filterProjectGroupsForHiddenHosts,
  filterReposForHiddenHosts,
  useHiddenExecutionHostIds
} from '@/runtime/hosts/hidden/use-hidden-remote-hosts'

type Catalog = Pick<RepoSlice, 'repos' | 'projectGroups'>
type Drop =
  | { kind: 'repo'; project: Repo; order: number }
  | {
      kind: 'group'
      ranks: ReadonlyMap<string, { tabOrder: number; ownerHostId?: ExecutionHostId | null }>
    }
  | { kind: 'root'; drop: RootProjectDrop }
type Preview = (drop: Drop, save: () => Promise<boolean>) => void

export const ProjectOrderPreview = createContext<Preview>((_drop, save) => void save())

function previewOrder(catalog: Catalog, move: Drop): Catalog {
  const { repos, projectGroups } = catalog
  if (move.kind === 'repo') {
    return {
      projectGroups,
      repos: repos.map((repo) =>
        isSameRepoRow(repo, move.project) && repo.projectGroupId === move.project.projectGroupId
          ? { ...repo, projectGroupOrder: move.order }
          : repo
      )
    }
  }
  if (move.kind === 'group') {
    return {
      repos,
      projectGroups: projectGroups.map((group) => {
        const update = move.ranks.get(group.id)
        return update && getRepoExecutionHostId(group) === update.ownerHostId
          ? { ...group, tabOrder: update.tabOrder }
          : group
      })
    }
  }
  const { groupUpdates, repoUpdates } = planRootProjectDrop(catalog, move.drop)
  const groups = new Map(groupUpdates.map((update) => [update.group, update]))
  const ranks = new Map(repoUpdates.map((update) => [update.repo, update.order]))
  return {
    repos: repos.map((repo) =>
      ranks.has(repo) ? { ...repo, projectGroupOrder: ranks.get(repo) } : repo
    ),
    projectGroups: projectGroups.map((group) => {
      const update = groups.get(group)
      return update
        ? {
            ...group,
            tabOrder: update.tabOrder ?? group.tabOrder,
            rootProjectOrder: update.rootProjectOrder ?? group.rootProjectOrder
          }
        : group
    })
  }
}

export function useSidebarProjectOrder() {
  const rawRepos = useAppStoreKey('repos')
  const rawProjectGroups = useAppStoreKey('projectGroups') ?? EMPTY_PROJECT_GROUPS
  const hiddenHostIds = useHiddenExecutionHostIds()
  const repos = useMemo(
    () => filterReposForHiddenHosts(rawRepos, hiddenHostIds),
    [rawRepos, hiddenHostIds]
  )
  const projectGroups = useMemo(
    () => filterProjectGroupsForHiddenHosts(rawProjectGroups, hiddenHostIds),
    [rawProjectGroups, hiddenHostIds]
  )
  const catalog = useMemo(() => ({ repos, projectGroups }), [repos, projectGroups])
  // Keep the save queue's rollback snapshots free of unconfirmed ranks.
  const [shown, show] = useOptimistic(catalog, previewOrder)
  const preview = useCallback<Preview>(
    (drop, save) => {
      startTransition(async () => {
        show(drop)
        const saved = await save().catch(() => false)
        if (!saved && drop.kind !== 'repo') {
          toast.error(
            translate(
              'auto.components.sidebar.projectOrderSaveFailed',
              'Could not save the complete project order'
            )
          )
        }
      })
    },
    [show]
  )
  return { ...shown, repoMap: getIndexedRepoMap(shown.repos), preview }
}
