/** A new pin goes last, so the earlier pins keep their shortcuts. */
export function toggleProjectPin(pinnedIds: readonly string[], id: string): string[] {
  return pinnedIds.includes(id) ? pinnedIds.filter((pinned) => pinned !== id) : [...pinnedIds, id]
}

/** Moves a pin to another's place. Pins of projects this list does not show keep theirs. */
export function moveProjectPin(
  pinnedIds: readonly string[],
  id: string,
  overId: string
): readonly string[] {
  const to = pinnedIds.indexOf(overId)
  if (to === -1 || id === overId || !pinnedIds.includes(id)) {
    return pinnedIds
  }
  return pinnedIds.filter((pinned) => pinned !== id).toSpliced(to, 0, id)
}

export function pinnedProjectsFirst<T extends { id: string }>(
  projects: readonly T[],
  pinnedIds: readonly string[]
): readonly T[] {
  const byId = new Map(projects.map((project) => [project.id, project]))
  const pinned = pinnedIds.flatMap((id) => byId.get(id) ?? [])
  if (pinned.length === 0) {
    return projects
  }
  const taken = new Set(pinned)
  return [...pinned, ...projects.filter((project) => !taken.has(project))]
}
