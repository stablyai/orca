import type { Worktree } from './workspace-list-types'
import { getWorktreeRowIdentity } from '../row-presentation/worktree-host-row-identity'

/** Keeps every listed row's ancestors although the filters hide them, as the desktop list does,
 * so a child is drawn under its parent instead of alone at the top of a lane. */
export function withFilteredOutAncestors(
  listed: Worktree[],
  all: readonly Worktree[],
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]> | undefined,
  canList: (row: Worktree) => boolean
): Worktree[] {
  if (!childrenByParentIdentity || childrenByParentIdentity.size === 0 || listed.length === 0) {
    return listed
  }
  const parentOf = new Map<string, string>()
  for (const [parent, children] of childrenByParentIdentity) {
    for (const child of children) {
      parentOf.set(getWorktreeRowIdentity(child), parent)
    }
  }
  const rowByIdentity = new Map(all.map((row) => [getWorktreeRowIdentity(row), row]))
  const shown = new Set(listed.map(getWorktreeRowIdentity))
  const added: Worktree[] = []
  for (const row of listed) {
    let parent = parentOf.get(getWorktreeRowIdentity(row))
    while (parent !== undefined && !shown.has(parent)) {
      shown.add(parent)
      const ancestor = rowByIdentity.get(parent)
      if (!ancestor || ancestor.isArchived === true || !canList(ancestor)) {
        break
      }
      added.push(ancestor)
      parent = parentOf.get(parent)
    }
  }
  return added.length === 0 ? listed : [...listed, ...added]
}
