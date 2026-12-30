import { toast } from 'sonner'
import type { Repo } from '#shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { copiesOnOtherHosts } from '@/lib/spaces/claim-added-projects'
import { moveProjects, type SpaceLayout } from '@/lib/spaces/space-layout'
import { spaceName } from './space-name'
import { readSpaces, saveSpaces } from '@/lib/spaces/space-storage'

/** `prepare` adds a new Space in the same save, so a failed one leaves nothing half done. */
export function moveReposToSpace(
  repos: readonly Repo[],
  spaceId: string,
  prepare = (layout: SpaceLayout): SpaceLayout => layout
): boolean {
  const state = useAppStore.getState()
  // One project can be on several computers, and a menu may know only one of them.
  const ids = repos
    .flatMap((repo) => [repo, ...copiesOnOtherHosts(state, repo)])
    .map(({ id }) => id)
  if (!saveSpaces((layout) => moveProjects(prepare(layout), ids, spaceId))) {
    return false
  }
  const target = readSpaces().layout.spaces.find((space) => space.id === spaceId)
  if (target) {
    const { filterRepoIds } = state
    if (filterRepoIds.some((id) => ids.includes(id))) {
      appStoreActions.setFilterRepoIds(filterRepoIds.filter((id) => !ids.includes(id)))
    }
    // The project leaves the list on screen, so say where it went.
    toast.success(
      translate('sidebar.spaces.moved', '{{name}} moved to {{space}}', {
        name: repos[0].displayName,
        space: spaceName(target, translate)
      })
    )
  }
  return true
}
