import type { PersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'

const pageTabIdsByView = new Map<PersonWorkspaceKey, ReadonlyMap<string, string>>()

/** Which tab in their list each page row of a view stands for, as its last frame drew them. */
export function setViewedPageTabIds(
  key: PersonWorkspaceKey,
  pageTabIds: ReadonlyMap<string, string> | null
): void {
  if (pageTabIds) {
    pageTabIdsByView.set(key, pageTabIds)
  } else {
    pageTabIdsByView.delete(key)
  }
}

/** The tab in their list a page row stands for. */
export function viewedPageTabId(key: PersonWorkspaceKey, browserPageId: string): string | null {
  return pageTabIdsByView.get(key)?.get(browserPageId) ?? null
}
