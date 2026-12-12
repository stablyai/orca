import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import type {
  RuntimeTerminalRename,
  RuntimeTerminalSetPaneTitle
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { RuntimeWorkspaceArchive } from '../../workspaces/archive/runtime-workspace-archive'

export abstract class RuntimeTerminalNames extends RuntimeWorkspaceArchive {
  async renameTerminal(handle: string, title: string | null): Promise<RuntimeTerminalRename> {
    // Switch point: a terminal main owns is renamed in main's layout, with or without a window.
    const mainRename = ORCA_LAYOUT_OWNER_IS_MAIN
      ? await this.renameTerminalInMainLayout(handle, title)
      : null
    if (mainRename) {
      return mainRename
    }
    // As the tab rename in the window: the name is stored trimmed, a blank one resets it.
    const customTitle = title?.trim() || null
    const pty = this.getLivePtyForHandle(handle)
    if (pty) {
      // Keep manual names out of process-title evidence or they read as the shell reclaiming the pane (#20626).
      pty.pty.manualTitle = customTitle
      const recordedTabId = (): string | null => this.paneOfPty(pty.pty).tabId
      this.touchMobileSessionSnapshotsForPty(pty.pty.ptyId)
      const list = pty.pty.worktreeId
      if (!windowOwns(list)) {
        // A teammate's own terminal is named in their workspace, headless as on a paired server.
        const tabId = recordedTabId() ?? pty.record.tabId
        if (tabId) {
          this.publishUnrenderedTerminalTitle(list, tabId, customTitle)
        }
        return { handle, tabId, title }
      }
      const tabIdForTitle = !this.notifier?.renameTerminal ? recordedTabId() : null
      if (tabIdForTitle) {
        this.publishUnrenderedTerminalTitle(pty.pty.worktreeId, tabIdForTitle, customTitle)
      }
      for (const leaf of this.leaves.values()) {
        if (leaf.ptyId === pty.pty.ptyId) {
          this.notifier?.renameTerminal(leaf.tabId, customTitle, leaf.worktreeId)
          return { handle, tabId: leaf.tabId, title }
        }
      }
      const tabId = recordedTabId() ?? pty.record.tabId
      // A window without this pane cannot publish the rename for paired clients.
      if (this.notifier?.renameTerminal && tabId) {
        this.publishUnrenderedTerminalTitle(pty.pty.worktreeId, tabId, customTitle)
        this.notifier.renameTerminal(tabId, customTitle, list)
      }
      return { handle, tabId, title }
    }
    this.assertGraphReady()
    const { leaf } = this.getLiveLeafForHandle(handle)
    this.notifier?.renameTerminal(leaf.tabId, customTitle, leaf.worktreeId)
    return { handle, tabId: leaf.tabId, title }
  }

  private publishUnrenderedTerminalTitle(
    worktreeId: string,
    tabId: string,
    customTitle: string | null
  ): void {
    this.persistHeadlessTerminalTitle(worktreeId, tabId, customTitle)
    this.applyHeadlessSessionTabPropsToSnapshot(worktreeId, tabId, {
      customTitle,
      ...(customTitle === null
        ? { title: this.headlessTerminalFallbackTitle(worktreeId, tabId) }
        : {})
    })
  }

  /** Names one pane of a split; the tab's own name is untouched. `assertActive` (a plugin's
   *  approval) is rechecked right before the name is written. */
  async setPaneTitle(
    handle: string,
    title: string | null,
    assertActive?: () => void
  ): Promise<RuntimeTerminalSetPaneTitle> {
    // Switch point: a pane main owns is named in main's layout, with or without a window.
    const mainTitle = ORCA_LAYOUT_OWNER_IS_MAIN
      ? await this.setPaneTitleInMainLayout(handle, title, assertActive)
      : null
    if (mainTitle) {
      return mainTitle
    }
    const { leaf } = this.getLiveLeafForHandle(handle)
    if (!this.hasAuthoritativeWindow() || !this.notifier?.setPaneTitle) {
      throw new Error('Pane titles require a running Orca desktop with set-pane-title support')
    }
    const normalizedTitle = title?.trim() || null
    assertActive?.()
    if (!this.notifier.setPaneTitle(leaf.tabId, leaf.leafId, normalizedTitle, leaf.worktreeId)) {
      throw new Error('runtime_unavailable')
    }
    return { handle, tabId: leaf.tabId, leafId: leaf.leafId, title: normalizedTitle }
  }
}
