import { toast } from 'sonner'
import type { Repo } from '#shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { moveProjects } from './space-layout'
import { spaceName } from './space-name'
import { readSpaces, saveSpaces } from './space-storage'

export function moveReposToSpace(repos: readonly Repo[], spaceId: string): void {
  const ids = repos.map((repo) => repo.id)
  const target = readSpaces().layout.spaces.find((space) => space.id === spaceId)
  if (target && saveSpaces((layout) => moveProjects(layout, ids, spaceId))) {
    const { filterRepoIds } = useAppStore.getState()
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
}
