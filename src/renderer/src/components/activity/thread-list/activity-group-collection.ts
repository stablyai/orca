/** Buckets `items` under the group each names; groups and their items keep the order they came in. */
export function collectActivityGroups<Item, Group extends { key: string }>(
  items: readonly Item[],
  groupOf: (item: Item) => Group
): (Group & { items: Item[] })[] {
  const groups = new Map<string, Group & { items: Item[] }>()
  for (const item of items) {
    const group = groupOf(item)
    const existing = groups.get(group.key)
    if (existing) {
      existing.items.push(item)
    } else {
      groups.set(group.key, { ...group, items: [item] })
    }
  }
  return [...groups.values()]
}
