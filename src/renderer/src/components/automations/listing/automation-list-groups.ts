export type AutomationProjectListGroup<T> = {
  id: string
  label: string | null
  items: T[]
}

/** Preserve the incoming sort within projects. Only unassigned rows use the empty key. */
export function groupAutomationListItemsByProject<T>(
  items: readonly T[],
  projectForItem: (item: T) => { id: string; label?: string } | null
): AutomationProjectListGroup<T>[] {
  const groups = new Map<string, AutomationProjectListGroup<T>>()
  const ungrouped: T[] = []
  for (const item of items) {
    const project = projectForItem(item)
    if (!project?.id) {
      ungrouped.push(item)
      continue
    }
    const { id, label } = project
    const group = groups.get(id)
    if (group) {
      group.items.push(item)
      if (!group.label && label) {
        group.label = label
      }
    } else {
      groups.set(id, { id, label: label || null, items: [item] })
    }
  }
  const result = [...groups.values()]
  if (ungrouped.length > 0) {
    result.push({ id: '', label: null, items: ungrouped })
  }
  return result
}
