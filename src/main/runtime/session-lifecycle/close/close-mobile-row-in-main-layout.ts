// In main-owned layouts, phone row closes use main's pane/tab close with or without a window.
import { browserPopupPageWebContentsId } from '../../../browser/guest-lifecycle/popups/browser-popup-page-id'
import { OrcaRuntimeWithRunningPaneMoves } from '../projection/running-pane-moves'
import {
  UnattributedSessionTabClose,
  type SessionTabCloseTarget
} from './refuse-unattributed-mobile-session-tab-close'
import type {
  RuntimeMobileSessionBrowserTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabCloseResult,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSessionTabCloseReason
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import {
  runtimeBrowserCommandsFactoryIsAvailable,
  tryCloseRuntimeBrowserEngineTab
} from '../../browser/installation/runtime-browser-commands-factory'
import { toWireWorkspaceId, windowOwns } from '../../session-tabs/person/person-workspace-target'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import {
  closeInMainLayout,
  type MainLayoutClose
} from '../../session-tabs/layout/main-layout-close-command'
import type { ExplicitCloseStop } from '../../session-tabs/terminal-retirement/explicit-terminal-close-pty-stops'
import {
  closeMobileEditorSessionTab,
  type MobileEditorSessionTab
} from './close-mobile-editor-session-tab'
import { retireTerminalSurfacesFromSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement'

export abstract class OrcaRuntimeWithCloseMobileRowInMainLayout extends OrcaRuntimeWithRunningPaneMoves {
  private readonly unattributedTabClose = new UnattributedSessionTabClose({
    homeTabListOf: (person, worktreeId) => this.homeTabListOf(person, worktreeId),
    ownProjectedFrame: (worktreeId, clientNavigationId) =>
      this.ownSessionTabListFrame(worktreeId, clientNavigationId, false, true),
    emitToClient: (frame, clientNavigationId) =>
      this.emitMobileSessionTabsSnapshotToClient(frame, clientNavigationId),
    republish: (worktreeId) => this.republishMobileSessionTabsSnapshot(worktreeId)
  })

  refuseUnattributedMobileSessionTabClose(
    tabId: string,
    caller: SessionTabCloseTarget
  ): Promise<RuntimeMobileSessionTabCloseResult> {
    return this.unattributedTabClose.refuse(tabId, caller)
  }

  protected abstract stopExplicitlyClosedTabPtys(
    ptyIds: readonly string[],
    addressedPtyId: string
  ): Promise<ExplicitCloseStop>

  /** Close parent::leaf as a pane or parent as a tab; null falls back for workspaces/rows main does not own. */
  protected async closeMobileRowInMainLayout(
    worktreeId: string,
    tabId: string,
    row: RuntimeMobileSessionTerminalTab,
    options: {
      force?: boolean
      reason?: RuntimeSessionTabCloseReason
      localPtyTeardownOwnedExternally?: boolean
    }
  ): Promise<MainLayoutClose | null> {
    const surfaces = startedMainTerminalSurfaces(this)
    if (!surfaces?.ownsWorkspace(worktreeId)) {
      return null
    }
    const close = await closeInMainLayout(
      {
        panesOfTab: (id) => surfaces.panesOfTab(id),
        applyLayoutCommand: (command) => this.applyLayoutCommand(command),
        stop: (ptyIds, addressed) => this.stopExplicitlyClosedTabPtys(ptyIds, addressed),
        remoteSessionIdOf: (id) =>
          this.getWorkspaceSessionForWorktree(worktreeId)?.remoteSessionIdsByTabId?.[id]
      },
      {
        worktreeId,
        tabId: row.parentTabId,
        leafId: row.leafId,
        wholeTab: row.id !== tabId,
        force: options.force,
        // A terminal-gone lifecycle echo does not authorize termination.
        stopEnded:
          options.localPtyTeardownOwnedExternally !== true &&
          (options.reason === undefined || options.reason === 'user'),
        recordClose: options.reason ?? 'user'
      }
    )
    if (close) {
      this.retireMainClosedRows(worktreeId, row.parentTabId, close.closesTab ? null : row.leafId)
    }
    return close
  }

  protected async closeMobileEditorSessionTab(
    worktreeId: string,
    tab: MobileEditorSessionTab,
    force: boolean | undefined
  ): Promise<void> {
    const notifier = this.notifier
    await closeMobileEditorSessionTab(
      this,
      {
        ...(notifier?.closeSessionTab
          ? {
              closeSessionTabInWindow: (tabId, wt) =>
                notifier.closeSessionTab!(tabId, wt, { force })
            }
          : {}),
        ownsMainLayoutTab: (id, tabId) =>
          startedMainTerminalSurfaces(this)?.ownedTabOf(id, tabId)?.id === tabId,
        applyLayoutCommand: (command) => this.applyLayoutCommand(command)
      },
      worktreeId,
      tab,
      force
    )
  }

  /** Close a browser row in a mobile session snapshot; returns false if refused for non-user lifecycle echoes. */
  protected async closeMobileBrowserSessionTab(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab,
    options: { force?: boolean; reason?: RuntimeSessionTabCloseReason },
    closeClientPage: (params: { worktree: string; page: string }) => Promise<unknown>
  ): Promise<boolean> {
    const pageId = tab.browserPageId
    const clientPage = pageId ? getRuntimeBrowserPageRegistry(this).getPage(pageId) : undefined
    if (clientPage) {
      await closeClientPage({
        worktree: `id:${toWireWorkspaceId(clientPage.workspaceId)}`,
        page: clientPage.browserPageId
      })
      return true
    }
    if (await tryCloseRuntimeBrowserEngineTab(this, worktreeId, pageId)) {
      return true
    }
    if (pageId && browserPopupPageWebContentsId(pageId) !== null) {
      if (this.agentBrowserBridge?.getRegisteredTabs(worktreeId).has(pageId)) {
        await this.agentBrowserBridge.closePopupPage?.(pageId).catch(() => {})
      }
      this.retireRuntimeOwnedBrowserSessionTab(worktreeId, pageId)
      return true
    }
    if (this.isOffscreenMobileSessionBrowserTab(snapshot, tab)) {
      await this.offscreenBrowserBackend!.closeTab(pageId!).catch(() => {})
      this.retireRuntimeOwnedBrowserSessionTab(worktreeId, pageId!)
      return true
    }
    if (!windowOwns(worktreeId) || !this.notifier?.closeSessionTab) {
      if (options.reason !== undefined && options.reason !== 'user') {
        return false
      }
      if (
        await this.closeHeadlessBrowserRow(
          worktreeId,
          pageId ?? tab.id,
          options.force,
          Boolean(pageId)
        )
      ) {
        return true
      }
      throw new Error('runtime_unavailable')
    }
    await this.notifier.closeSessionTab(tab.id, worktreeId)
    return true
  }

  /** Close a persisted headless browser tab or page when no browser backend runs; preserves pin guard unless forced. */
  protected async closeHeadlessBrowserRow(
    worktreeId: string,
    tabId: string,
    force: boolean | undefined,
    preferPage = false
  ): Promise<boolean> {
    if (runtimeBrowserCommandsFactoryIsAvailable() || this.offscreenBrowserBackend) {
      return false
    }
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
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
    const reply = await this.applyLayoutCommand(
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
      this.serveBrowserTabs.dropSavedPages(
        worktreeId,
        browserTab.id,
        singlePage ? tabId : undefined
      )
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
      this.retireRuntimeOwnedBrowserSessionTab(worktreeId, retiredPageId, { skipSavedClose: true })
    }
    await this.serveBrowserTabs.closesSettled()
    return true
  }

  /** Retire rows immediately: window snapshots and exiting SSH registrations lag main's close. leafId=null retires the tab. Interim until main merges layout per commit. */
  private retireMainClosedRows(worktreeId: string, tabId: string, leafId: string | null): void {
    let snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    const rows = (snapshot?.tabs ?? []).filter(
      (candidate): candidate is RuntimeMobileSessionTerminalTab =>
        candidate.type === 'terminal' &&
        candidate.parentTabId === tabId &&
        (leafId === null || candidate.leafId === leafId)
    )
    for (const row of rows) {
      const proof = snapshot && this.getMobileSessionTerminalRetirementProof(worktreeId, row)
      const retired =
        snapshot &&
        retireTerminalSurfacesFromSnapshot({
          snapshot,
          ptyId: row.ptyId ?? row.parentLayout?.ptyIdsByLeafId?.[row.leafId] ?? '',
          exactSurfaces: [{ parentTabId: tabId, leafId: row.leafId }],
          exactOnly: true,
          ...(proof ? { retirementProofs: [proof] } : {})
        })
      snapshot = retired ? retired.snapshot : snapshot
    }
    if (snapshot && rows.length > 0) {
      this.storeMobileSessionSnapshot(worktreeId, snapshot)
      this.notifyMobileSessionTabsChanged(worktreeId)
    }
  }
}
