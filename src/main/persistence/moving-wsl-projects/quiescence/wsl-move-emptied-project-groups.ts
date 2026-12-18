import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import {
  isLocalWslMoveRow,
  withoutWslMovedFolderWorkspaces,
  withoutWslMovedRepos
} from './wsl-move-scope-guard'

type GroupMember = {
  id: string
  projectGroupId?: string | null
  connectionId?: string | null
  executionHostId?: string | null
}

/**
 * Hide local groups a committed move emptied: their host keeps the same-id copy, so the retained
 * one would list twice. Groups with a shown project, or never holding a moved one, stay.
 */
export function withoutWslEmptiedProjectGroups<G extends ProjectGroup>(
  groups: G[],
  repos: GroupMember[],
  folderWorkspaces: GroupMember[]
): G[] {
  const shownRepos = withoutWslMovedRepos(repos)
  const shownFolders = withoutWslMovedFolderWorkspaces(folderWorkspaces)
  if (
    groups.length === 0 ||
    (shownRepos.length === repos.length && shownFolders.length === folderWorkspaces.length)
  ) {
    return groups
  }
  const shownRows = new Set<GroupMember>([...shownRepos, ...shownFolders])
  const withShown = new Set<string>()
  const withHidden = new Set<string>()
  for (const row of [...repos, ...folderWorkspaces]) {
    if (row.projectGroupId) {
      ;(shownRows.has(row) ? withShown : withHidden).add(row.projectGroupId)
    }
  }
  const childrenOf = new Map<string, G[]>()
  for (const group of groups) {
    if (group.parentGroupId) {
      childrenOf.set(group.parentGroupId, [...(childrenOf.get(group.parentGroupId) ?? []), group])
    }
  }
  const emptied = new Map<string, boolean>()
  const isEmptied = (group: G): boolean => {
    const known = emptied.get(group.id)
    if (known !== undefined) {
      return known
    }
    emptied.set(group.id, false) // A parent cycle keeps the group.
    const children = childrenOf.get(group.id) ?? []
    const result =
      isLocalWslMoveRow(group) &&
      !withShown.has(group.id) &&
      (withHidden.has(group.id) || children.length > 0) &&
      children.every(isEmptied)
    emptied.set(group.id, result)
    return result
  }
  return groups.filter((group) => !isEmptied(group))
}
