import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import { projectGroupIconFeedKey } from '../../../../src/shared/sidebar-list/catalog/repo-icon-data-urls-contract'

/** The [feed key, image id] pairs that belong to project groups among a host's icon ids. */
export function projectGroupIconIds(
  iconIds: Iterable<readonly [string, string]>
): (readonly [string, string])[] {
  return [...iconIds].filter(
    ([key]) => projectGroupIdFromRepoId(key.slice(key.indexOf('|') + 1)) !== null
  )
}

/** Image icons drawn from the host's small PNGs: catalogs withhold uploads, and the page shell refuses https. */
export function withProjectGroupImages(
  groups: readonly ProjectGroup[],
  imageByFeedKey: (key: string) => string | null | undefined
): ProjectGroup[] {
  return groups.map((group) => {
    if (group.icon && group.icon.type !== 'image') {
      return group
    }
    const src = imageByFeedKey(projectGroupIconFeedKey(group))
    return src ? { ...group, icon: { type: 'image', src, source: 'upload' } } : group
  })
}
