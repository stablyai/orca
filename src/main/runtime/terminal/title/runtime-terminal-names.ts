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
      const recordedTabId = (): string | null => this.paneOfPty(pty.pty).tabId
      const list = pty.pty.worktreeId
      if (!windowOwns(list)) {
        // Keep manual names out of process-title evidence or they read as the shell reclaiming the pane (#20626).
        pty.pty.manualTitle = customTitle
        this.touchMobileSessionSnapshotsForPty(pty.pty.ptyId)
        // A teammate's own terminal is named in their workspace, headless as on a paired server.
        const tabId = recordedTabId() ?? pty.record.tabId
        if (tabId) {
          this.publishUnrenderedTerminalTitle(list, tabId, customTitle)
        }
        return { handle, tabId, title }
      }
      if (!this.notifier?.renameTerminal) {
        pty.pty.manualTitle = customTitle
        this.touchMobileSessionSnapshotsForPty(pty.pty.ptyId)
        const tabIdForTitle = recordedTabId()
        if (tabIdForTitle) {
          this.publishUnrenderedTerminalTitle(pty.pty.worktreeId, tabIdForTitle, customTitle)
        }
        return { handle, tabId: tabIdForTitle ?? pty.record.tabId, title }
      }
      for (const leaf of this.leaves.values()) {
        if (leaf.ptyId === pty.pty.ptyId) {
          const storedTitle = await this.applyWindowTerminalRename(
            leaf.tabId,
            customTitle,
            leaf.worktreeId
          )
          pty.pty.manualTitle = storedTitle
          this.touchMobileSessionSnapshotsForPty(pty.pty.ptyId)
          return { handle, tabId: leaf.tabId, title: storedTitle }
        }
      }
      const tabId = recordedTabId() ?? pty.record.tabId
      // A window without this pane cannot publish the rename for paired clients.
      if (tabId) {
        const windowResult = await this.notifier.renameTerminal(tabId, customTitle, list)
        const storedTitle = windowResult && windowResult.applied ? windowResult.title : customTitle
        pty.pty.manualTitle = storedTitle
        this.touchMobileSessionSnapshotsForPty(pty.pty.ptyId)
        this.publishUnrenderedTerminalTitle(pty.pty.worktreeId, tabId, storedTitle)
        return { handle, tabId, title: storedTitle }
      }
      pty.pty.manualTitle = customTitle
      this.touchMobileSessionSnapshotsForPty(pty.pty.ptyId)
      return { handle, tabId, title }
    }
    this.assertGraphReady()
    const { leaf } = this.getLiveLeafForHandle(handle)
    if (!this.notifier?.renameTerminal) {
      return { handle, tabId: leaf.tabId, title }
    }
    const storedTitle = await this.applyWindowTerminalRename(
      leaf.tabId,
      customTitle,
      leaf.worktreeId
    )
    return { handle, tabId: leaf.tabId, title: storedTitle }
  }

  private async applyWindowTerminalRename(
    tabId: string,
    customTitle: string | null,
    worktreeId: string
  ): Promise<string | null> {
    if (!this.notifier?.renameTerminal) {
      throw new Error('renderer_unavailable')
    }
    const result = await this.notifier.renameTerminal(tabId, customTitle, worktreeId)
    if (result === undefined) {
      return customTitle
    }
    if (!result.applied) {
      throw new Error('renderer_unavailable')
    }
    return result.title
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

  /** Names one pane of a split; the tab's own name is untouched. */
  async setPaneTitle(handle: string, title: string | null): Promise<RuntimeTerminalSetPaneTitle> {
    // Switch point: a pane main owns is named in main's layout, with or without a window.
    const mainTitle = ORCA_LAYOUT_OWNER_IS_MAIN
      ? await this.setPaneTitleInMainLayout(handle, title)
      : null
    if (mainTitle) {
      return mainTitle
    }
    const { leaf } = this.getLiveLeafForHandle(handle)
    if (!this.hasAuthoritativeWindow() || !this.notifier?.setPaneTitle) {
      throw new Error('Pane titles require a running Orca desktop with set-pane-title support')
    }
    const normalizedTitle = title?.trim() || null
    const result = await this.notifier.setPaneTitle(
      leaf.tabId,
      leaf.leafId,
      normalizedTitle,
      leaf.worktreeId
    )
    if (!result.applied) {
      throw new Error('renderer_unavailable')
    }
    return { handle, tabId: leaf.tabId, leafId: leaf.leafId, title: result.title }
  }
}
