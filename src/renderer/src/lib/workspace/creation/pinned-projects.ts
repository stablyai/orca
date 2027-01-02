/** A new pin goes last, so the earlier pins keep their shortcuts. */
export function toggleProjectPin(pinnedIds: readonly string[], id: string): string[] {
  return pinnedIds.includes(id) ? pinnedIds.filter((pinned) => pinned !== id) : [...pinnedIds, id]
}

/** Moves a shown pin to another's place. Pins this list does not show keep theirs. */
export function moveProjectPin(
  pinnedIds: readonly string[],
  isShown: (id: string) => boolean,
  id: string,
  overId: string
): readonly string[] {
  const shown = pinnedIds.filter(isShown)
  const to = shown.indexOf(overId)
  if (to === -1 || id === overId || !shown.includes(id)) {
    return pinnedIds
  }
  const moved = shown.filter((pinned) => pinned !== id).toSpliced(to, 0, id)
  let next = 0
  return pinnedIds.map((pinned) => (isShown(pinned) ? moved[next++] : pinned))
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

/** Pins `id` at `index` among the other shown pins. The rest, shown or not, stay in their order. */
export function placeProjectPin(
  pinnedIds: readonly string[],
  otherShownPins: readonly string[],
  id: string,
  index: number
): string[] {
  const others = pinnedIds.filter((pinned) => pinned !== id)
  // Beside the pin before it: the next shown one can be a chosen project from far down the list.
  const at =
    index > 0
      ? others.indexOf(otherShownPins[index - 1]) + 1
      : Math.max(0, others.indexOf(otherShownPins[0]))
  return others.toSpliced(at, 0, id)
}
