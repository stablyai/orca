export type LibraryKind = 'knowledge' | 'skill' | 'agent' | 'rule' | 'learning'

export type LibraryItem = {
  id: string
  source: string
  kind: LibraryKind
  path: string
  title: string
  summary: string
  body: string
}

export type LibraryScope = 'all' | 'org' | 'repo'

export const LIBRARY_KIND_ORDER: readonly LibraryKind[] = [
  'knowledge',
  'skill',
  'agent',
  'rule',
  'learning'
]

export function sourceLabel(source: string): string {
  return source === 'org' ? 'Org-wide' : source.replace(/^repo:/, '')
}

export function filterLibraryItems(
  items: readonly LibraryItem[],
  filters: { kind: LibraryKind; scope: LibraryScope; query: string }
): LibraryItem[] {
  const needle = filters.query.trim().toLowerCase()
  return items.filter((item) => {
    if (item.kind !== filters.kind) {
      return false
    }
    if (filters.scope === 'org' && item.source !== 'org') {
      return false
    }
    if (filters.scope === 'repo' && item.source === 'org') {
      return false
    }
    return (
      !needle ||
      item.title.toLowerCase().includes(needle) ||
      item.summary.toLowerCase().includes(needle) ||
      item.body.toLowerCase().includes(needle)
    )
  })
}
