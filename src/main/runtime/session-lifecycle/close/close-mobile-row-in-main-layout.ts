// In main-owned layouts, phone row closes use main's pane/tab close with or without a window.
import { browserPopupPageWebContentsId } from '../../../browser/guest-lifecycle/popups/browser-popup-page-id'
import { OrcaRuntimeWithRefuseUnattributedMobileSessionTabClose } from './refuse-unattributed-mobile-session-tab-close'
import type {
  RuntimeMobileSessionBrowserTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSessionTabCloseReason
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { toWireWorkspaceId, windowOwns } from '../../session-tabs/person/person-workspace-target'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { tryCloseRuntimeBrowserEngineTab } from '../../browser/installation/runtime-browser-commands-factory'
import type { RuntimeEdgeCommandSurface } from '../../construction/runtime-edge-command-controller'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import {
  closeInMainLayout,
  type MainLayoutClose
} from '../../session-tabs/layout/main-layout-close-command'
import type { ExplicitCloseStop } from '../../session-tabs/terminal-retirement/explicit-terminal-close-pty-stops'
import { retireHeadlessMobileSessionEditorTab } from '../../session-tabs/restoration/headless-editor-tabs'
import { retireTerminalSurfacesFromSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement'
import { closePersistedHeadlessBrowserTab } from './headless-browser-tab-close'

export abstract class OrcaRuntimeWithCloseMobileRowInMainLayout extends OrcaRuntimeWithRefuseUnattributedMobileSessionTabClose {
  declare browserTabClose: RuntimeEdgeCommandSurface['browserTabClose']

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
        recordClose: options.reason === undefined || options.reason === 'user' ? 'user' : 'cleanup'
      }
    )
    if (close) {
      this.retireMainClosedRows(worktreeId, row.parentTabId, close.closesTab ? null : row.leafId)
    }
    return close
  }

  /** A headless editor or diff row: main's layout closes it by id (a diff has no saved file to
   *  retire by path); otherwise it retires through the host-owned session. An unsaved draft refuses
   *  unless forced. False when nothing held it. */
  protected async closeHeadlessEditorRow(
    worktreeId: string,
    tab: { id: string; type: string; filePath?: string; isDirty?: boolean },
    force: boolean | undefined
  ): Promise<boolean> {
    return (
      (await this.closeEditorRowInMainLayout(worktreeId, tab, force)) ??
      retireHeadlessMobileSessionEditorTab(this, worktreeId, tab, force)
    )
  }

  /** Closes a persisted headless browser tab when no browser backend is available (#70846). */
  protected async closeHeadlessBrowserRow(
    worktreeId: string,
    tabId: string,
    force: boolean | undefined
  ): Promise<boolean> {
    return closePersistedHeadlessBrowserTab(
      {
        getWorkspaceSessionForWorktree: (id) => this.getWorkspaceSessionForWorktree(id),
        ownsWorkspaceInMainLayout: (id) =>
          startedMainTerminalSurfaces(this)?.ownsWorkspace(id) === true,
        closeTabsInMainLayout: (workspace, id, forceClose) =>
          this.applyLayoutCommand({
            type: 'closeTabs',
            workspace,
            tabIds: [id],
            ...(forceClose ? { force: true } : { refusePinned: true })
          }),
        closeSavedBrowserPage: (id, pageId) => this.serveBrowserTabs.closed(id, pageId),
        closesSettled: () => this.serveBrowserTabs.closesSettled()
      },
      worktreeId,
      tabId,
      force
    )
  }

  /** Client-hosted, offscreen, headless-persisted and renderer browser pages each own their retirement path. */
  protected async closeMobileBrowserTab(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab,
    force: boolean | undefined
  ): Promise<void> {
    const pageId = tab.browserPageId
    const clientPage = pageId ? getRuntimeBrowserPageRegistry(this).getPage(pageId) : undefined
    if (clientPage) {
      await this.browserTabClose({
        worktree: `id:${toWireWorkspaceId(clientPage.workspaceId)}`,
        page: clientPage.browserPageId
      })
      return
    }
    if (await tryCloseRuntimeBrowserEngineTab(this, worktreeId, pageId)) {
      return
    }
    if (pageId && browserPopupPageWebContentsId(pageId) !== null) {
      if (this.agentBrowserBridge?.getRegisteredTabs(worktreeId).has(pageId)) {
        await this.agentBrowserBridge.closePopupPage?.(pageId).catch(() => {})
      }
      this.retireRuntimeOwnedBrowserSessionTab(worktreeId, pageId)
      return
    }
    if (this.isOffscreenMobileSessionBrowserTab(snapshot, tab)) {
      await this.offscreenBrowserBackend!.closeTab(pageId!).catch(() => {})
      this.retireRuntimeOwnedBrowserSessionTab(worktreeId, pageId!)
      return
    }
    if (!windowOwns(worktreeId) || !this.notifier?.closeSessionTab) {
      const retired = pageId ? this.retireRuntimeOwnedBrowserSessionTab(worktreeId, pageId) : false
      if (retired) {
        await this.serveBrowserTabs.closesSettled()
      } else if (!(await this.closeHeadlessBrowserRow(worktreeId, tab.id, force))) {
        throw new Error('runtime_unavailable')
      }
      return
    }
    await this.notifier.closeSessionTab(tab.id, worktreeId)
  }

  private async closeEditorRowInMainLayout(
    worktreeId: string,
    tab: { id: string; isDirty?: boolean },
    force: boolean | undefined
  ): Promise<true | null> {
    if (!startedMainTerminalSurfaces(this)?.ownsWorkspace(worktreeId)) {
      return null
    }
    const reply = await this.applyLayoutCommand({
      type: 'closeTabs',
      workspace: worktreeId,
      tabIds: [tab.id],
      ...(force ? { force: true } : tab.isDirty ? { dirtyTabIds: [tab.id] } : {})
    })
    const refusal = reply.ok ? reply.result.refused?.[0]?.code : reply.code
    if (refusal) {
      throw new Error(refusal)
    }
    return true
  }

  /** Retire rows immediately: window snapshots and exiting SSH registrations lag main's close. leafId=null retires the tab. Interim until main merges layout per commit (L260). */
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
