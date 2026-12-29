import { START_PAGE_DRAFT_SCOPE_PREFIX } from '#shared/native-chat/input/drafts/draft-namespace'

// One entry for each page, so windows never overwrite each other's.
export const START_PAGE_ENTRIES = 'orca:startPageDraft:v1:'

/** For a page that is put away, whichever profile saved it. */
export function deleteStartPageEntry(scope: string): void {
  const key = scope.slice(START_PAGE_DRAFT_SCOPE_PREFIX.length)
  for (const name of Object.keys(localStorage)) {
    if (name.startsWith(START_PAGE_ENTRIES) && name.endsWith(`:${key}`)) {
      localStorage.removeItem(name)
    }
  }
}
