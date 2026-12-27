import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import {
  hasWslMoveHiddenRows,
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
  readMembers: () => { repos: GroupMember[]; folderWorkspaces: GroupMember[] }
): G[] {
  if (groups.length === 0 || !hasWslMoveHiddenRows()) {
    return groups
  }
  const { repos, folderWorkspaces } = readMembers()
  const shownRepos = withoutWslMovedRepos(repos)
  const shownFolders = withoutWslMovedFolderWorkspaces(folderWorkspaces)
  if (shownRepos.length === repos.length && shownFolders.length === folderWorkspaces.length) {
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
  // Keyed by row: a same-id group on another host must never share a local group's result.
  const emptied = new Map<G, boolean>()
  const isEmptied = (group: G): boolean => {
    const known = emptied.get(group)
    if (known !== undefined) {
      return known
    }
    emptied.set(group, false) // A parent cycle keeps the group.
    const children = childrenOf.get(group.id) ?? []
    const result =
      isLocalWslMoveRow(group) &&
      !withShown.has(group.id) &&
      (withHidden.has(group.id) || children.length > 0) &&
      children.every(isEmptied)
    emptied.set(group, result)
    return result
  }
  return groups.filter((group) => !isEmptied(group))
}
