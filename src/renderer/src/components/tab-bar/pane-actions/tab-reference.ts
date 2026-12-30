import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'

export type TabReferenceKind = 'terminal' | 'chat' | 'editor' | 'browser'

export type TabReference = {
  unifiedTabId: string
  kind: TabReferenceKind
  /** Page id accepted by `orca tab` `--page` (the remote page id for paired-server tabs). */
  browserPageId?: string | null
  filePath?: string | null
  /** Terminal entity id (`parentTabId` in `session.tabs.listAll`) when it differs from `unifiedTabId`. */
  terminalTabId?: string | null
  /** Orca session id for native chat tabs, needed when reopened tab ids do not embed it. */
  orcaSessionId?: string | null
}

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

// Keep `orcaTabId: <id>` on line 1 for backwards compatibility, then add the tab kind and
// CLI-usable identifier so agents can act on the tab without guessing by title or URL.
export function formatTabReference(reference: TabReference): string {
  const lines = [`orcaTabId: ${reference.unifiedTabId}`, `tabKind: ${reference.kind}`]
  if (reference.kind === 'browser' && reference.browserPageId) {
    lines.push(`browserPageId: ${reference.browserPageId}`)
  }
  if (reference.kind === 'editor' && reference.filePath) {
    lines.push(`filePath: ${reference.filePath}`)
  }
  if (reference.kind === 'chat' && reference.orcaSessionId) {
    lines.push(`orcaSessionId: ${reference.orcaSessionId}`)
  }
  if (
    reference.kind === 'terminal' &&
    reference.terminalTabId &&
    reference.terminalTabId !== reference.unifiedTabId
  ) {
    lines.push(`terminalTabId: ${reference.terminalTabId}`)
  }
  return lines.join('\n')
}
