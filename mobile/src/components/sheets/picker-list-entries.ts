export type PickerListItem = { id: string; label: string; detail?: string }

export type PickerListSection<T extends PickerListItem> = {
  id: string
  title: string
  items: readonly T[]
}

export type PickerListEntry<T extends PickerListItem> =
  | { kind: 'header'; key: string; title: string; first: boolean }
  | { kind: 'row'; key: string; item: T; isFirst: boolean; isLast: boolean }

/** Flattens grouped or flat picker rows into card-bounded FlatList entries; suppresses a lone section header. */
export function buildPickerListEntries<T extends PickerListItem>(
  items: readonly T[],
  sections?: readonly PickerListSection<T>[]
): PickerListEntry<T>[] {
  const nonEmptySections = sections?.filter((section) => section.items.length > 0)
  if (nonEmptySections && nonEmptySections.length >= 2) {
    const entries: PickerListEntry<T>[] = []
    for (let sIndex = 0; sIndex < nonEmptySections.length; sIndex += 1) {
      const section = nonEmptySections[sIndex]
      entries.push({
        kind: 'header',
        key: `header:${section.id}`,
        title: section.title,
        first: sIndex === 0
      })
      for (let i = 0; i < section.items.length; i += 1) {
        const item = section.items[i]
        entries.push({
          kind: 'row',
          key: item.id,
          item,
          isFirst: i === 0,
          isLast: i === section.items.length - 1
        })
      }
    }
    return entries
  }

  const rows = nonEmptySections && nonEmptySections.length === 1 ? nonEmptySections[0].items : items
  return rows.map((item, index) => ({
    kind: 'row',
    key: item.id,
    item,
    isFirst: index === 0,
    isLast: index === rows.length - 1
  }))
}
