import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../src/shared/quick-open/quick-open-path-search'

// toLowerCase picks ς or σ by position in the word; fold both to σ so a partial name still matches.
const lowerFolderText = (text: string): string => text.toLowerCase().replaceAll('\u03c2', '\u03c3')

export function searchHostFolders<T extends { name: string }>(
  folders: readonly T[],
  query: string
): T[] {
  const search = toComposedSearchQuery(lowerFolderText(query.trim()))
  return folders.filter((folder) =>
    includesComposedSearchText(lowerFolderText(folder.name), search)
  )
}
