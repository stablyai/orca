import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type { ServeBrowserTabs } from '../../browser/headless/serve-browser-tabs'
import { runtimeBrowserCommandsFactoryIsAvailable } from '../../browser/installation/runtime-browser-commands-factory'

export type SavedBrowserTabCloseHost = {
  hasOffscreenBrowser(): boolean
  getSession(worktreeId: string): WorkspaceSessionState | null
  applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  getServeTabs(): Pick<ServeBrowserTabs, 'dropSavedPages' | 'closesSettled'>
  retireRow(worktreeId: string, pageId: string, options: { skipSavedClose: true }): void
}

/** Closes a browser tab or page that only the saved layout holds, on a host running no browser. */
export class SavedBrowserTabClose {
  constructor(private readonly host: SavedBrowserTabCloseHost) {}

  /** Close a persisted headless browser tab or page when no browser backend runs; preserves pin guard unless forced. */
  async close(
    worktreeId: string,
    tabId: string,
    force: boolean | undefined,
    preferPage = false
  ): Promise<boolean> {
    if (runtimeBrowserCommandsFactoryIsAvailable() || this.host.hasOffscreenBrowser()) {
      return false
    }
    const session = this.host.getSession(worktreeId)
    const unifiedTabs = session?.unifiedTabs?.[worktreeId] ?? []
    const browserTabs = session?.browserTabsByWorktree?.[worktreeId] ?? []
    const pageMatchedTab = browserTabs.find((e) =>
      (e.pageIds?.length ? e.pageIds : [e.id]).includes(tabId)
    )
    const unified = unifiedTabs.find((e) => e.contentType === 'browser' && e.id === tabId)
    const browserTab = preferPage
      ? (pageMatchedTab ??
        (unified ? browserTabs.find((e) => e.id === unified.entityId) : undefined))
      : unified
        ? browserTabs.find((e) => e.id === unified.entityId)
        : pageMatchedTab
    if (!unified && !browserTab) {
      return false
    }
    const singlePage = Boolean(
      (preferPage || !unified) &&
      browserTab?.pageIds &&
      browserTab.pageIds.length > 1 &&
      browserTab.pageIds.includes(tabId)
    )
    const entryId =
      unified?.id ??
      unifiedTabs.find((e) => e.contentType === 'browser' && e.entityId === browserTab!.id)?.id ??
      browserTab!.id
    const reply = await this.host.applyLayoutCommand(
      singlePage
        ? {
            type: 'closeBrowserPage',
            workspace: worktreeId,
            browserTabId: browserTab!.id,
            pageId: tabId
          }
        : {
            type: 'closeTabs',
            workspace: worktreeId,
            tabIds: [entryId],
            ...(force ? { force: true } : { refusePinned: true })
          }
    )
    if (!reply.ok && reply.code === 'workspace_not_found') {
      return false
    }
    const refusal = reply.ok ? reply.result.refused?.[0]?.code : reply.code
    if (refusal) {
      throw new Error(refusal)
    }
    if (
      !reply.ok ||
      (!singlePage && reply.result.closed && !reply.result.closed.includes(entryId))
    ) {
      return false
    }
    if (browserTab) {
      this.host
        .getServeTabs()
        .dropSavedPages(worktreeId, browserTab.id, singlePage ? tabId : undefined)
    }
    const retiredPageIds = singlePage
      ? [tabId]
      : [
          ...new Set([
            ...(browserTab?.pageIds ?? []),
            ...(browserTab?.activePageId ? [browserTab.activePageId] : []),
            browserTab?.id ?? tabId
          ])
        ]
    for (const retiredPageId of retiredPageIds) {
      this.host.retireRow(worktreeId, retiredPageId, { skipSavedClose: true })
    }
    await this.host.getServeTabs().closesSettled()
    return true
  }
}
