import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'

export { formatTabReference } from '../../../../../shared/tab-reference/tab-reference'
export type {
  TabReference,
  TabReferenceKind
} from '../../../../../shared/tab-reference/tab-reference'

/** Resolve the `browserPageId` an agent can pass to `orca` CLI commands for this browser tab. */
export function resolveBrowserTabReferencePageId(
  tab: Pick<BrowserWorkspace, 'id' | 'activePageId' | 'pageIds'>,
  browserPagesByWorkspace: Record<string, BrowserPage[]>,
  remoteBrowserPageHandlesByPageId: Record<string, Pick<RemoteBrowserPageHandle, 'remotePageId'>>
): string | null {
  const pages = browserPagesByWorkspace[tab.id] ?? []
  const activePage = pages.find((page) => page.id === tab.activePageId) ?? pages[0] ?? null
  if (activePage) {
    return (
      remoteBrowserPageHandlesByPageId[activePage.id]?.remotePageId ??
      activePage.remoteBrowserPageId ??
      activePage.id
    )
  }
  return tab.activePageId ?? tab.pageIds?.[0] ?? null
}
