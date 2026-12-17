// In main-owned layouts, phone row closes use main's pane/tab close with or without a window.
import { OrcaRuntimeWithRefuseUnattributedMobileSessionTabClose } from './refuse-unattributed-mobile-session-tab-close'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeSessionTabCloseReason } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { SESSION_TAB_NOT_FOUND_ERROR } from '../../../../shared/workspace-layout/client-views/session-tab-close'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import {
  closeInMainLayout,
  type MainLayoutClose
} from '../../session-tabs/layout/main-layout-close-command'
import type { ExplicitCloseStop } from '../../session-tabs/terminal-retirement/explicit-terminal-close-pty-stops'
import {
  findListedEditorFile,
  retireHeadlessMobileSessionEditorTab
} from '../../session-tabs/restoration/headless-editor-tabs'
import { retireTerminalSurfacesFromSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement'

export abstract class OrcaRuntimeWithCloseMobileRowInMainLayout extends OrcaRuntimeWithRefuseUnattributedMobileSessionTabClose {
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

  // A paired desktop can open or close editor tabs in workspaces the host window has not mounted.
  protected async closeMobileEditorSessionTab(
    worktreeId: string,
    tab: { id: string; type: string; filePath?: string; isDirty?: boolean },
    force: boolean | undefined
  ): Promise<void> {
    if (windowOwns(worktreeId) && this.notifier?.closeSessionTab) {
      try {
        await this.notifier.closeSessionTab(tab.id, worktreeId)
        return
      } catch (error) {
        if (!(
          error instanceof Error &&
          (error.message === SESSION_TAB_NOT_FOUND_ERROR ||
            error.message === 'renderer_unavailable')
        )) {
          throw error
        }
      }
    }
    if (!(await this.closeHeadlessEditorRow(worktreeId, tab, force))) {
      throw new Error('runtime_unavailable')
    }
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

  private async closeEditorRowInMainLayout(
    worktreeId: string,
    tab: { id: string; filePath?: string; isDirty?: boolean },
    force: boolean | undefined
  ): Promise<true | null> {
    if (!startedMainTerminalSurfaces(this)?.ownsWorkspace(worktreeId)) {
      return null
    }
    const isDirty = Boolean(tab.isDirty) || this.hasPersistedEditorDraft(worktreeId, tab)
    const reply = await this.applyLayoutCommand({
      type: 'closeTabs',
      workspace: worktreeId,
      tabIds: [tab.id],
      ...(force ? { force: true } : isDirty ? { dirtyTabIds: [tab.id] } : {})
    })
    const refusal = reply.ok ? reply.result.refused?.[0]?.code : reply.code
    if (refusal) {
      throw new Error(refusal)
    }
    return true
  }

  private hasPersistedEditorDraft(
    worktreeId: string,
    tab: { id: string; filePath?: string }
  ): boolean {
    if (!tab.filePath) {
      return false
    }
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    const files = session?.openFilesByWorktree?.[worktreeId]
    return (
      !!session &&
      !!files &&
      findListedEditorFile(files, session, worktreeId, { id: tab.id, filePath: tab.filePath })
        ?.dirtyDraftContent !== undefined
    )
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
