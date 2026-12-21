import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import type {
  RuntimeTerminalRename,
  RuntimeTerminalSetPaneTitle
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { RuntimeWorkspaceArchive } from '../../workspaces/archive/runtime-workspace-archive'

export abstract class RuntimeTerminalNames extends RuntimeWorkspaceArchive {
  /** `userRename`: the user typed this name; without it, a client applied the title. */
  async renameTerminal(
    handle: string,
    title: string | null,
    options?: { userRename?: true }
  ): Promise<RuntimeTerminalRename> {
    // A terminal main owns is renamed in main's layout, with or without a window.
    const mainRename = await this.renameTerminalInMainLayout(handle, title, options)
    if (mainRename) {
      return mainRename
    }
    const windowOptions = options?.userRename ? undefined : ({ recordInteraction: false } as const)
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
          this.notifier?.renameTerminal(leaf.tabId, customTitle, leaf.worktreeId, windowOptions)
          return { handle, tabId: leaf.tabId, title }
        }
      }
      const tabId = recordedTabId() ?? pty.record.tabId
      // A window without this pane cannot publish the rename for paired clients.
      if (this.notifier?.renameTerminal && tabId) {
        this.publishUnrenderedTerminalTitle(pty.pty.worktreeId, tabId, customTitle)
        this.notifier.renameTerminal(tabId, customTitle, list, windowOptions)
      }
      return { handle, tabId, title }
    }
    this.assertGraphReady()
    const { leaf } = this.getLiveLeafForHandle(handle)
    this.notifier?.renameTerminal(leaf.tabId, customTitle, leaf.worktreeId, windowOptions)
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

  /** Names one pane of a split; the tab's own name is untouched. */
  async setPaneTitle(handle: string, title: string | null): Promise<RuntimeTerminalSetPaneTitle> {
    // A pane main owns is named in main's layout, with or without a window.
    const mainTitle = await this.setPaneTitleInMainLayout(handle, title)
    if (mainTitle) {
      return mainTitle
    }
    const { leaf } = this.getLiveLeafForHandle(handle)
    if (!this.hasAuthoritativeWindow() || !this.notifier?.setPaneTitle) {
      throw new Error('Pane titles require a running Orca desktop with set-pane-title support')
    }
    const normalizedTitle = title?.trim() || null
    if (!this.notifier.setPaneTitle(leaf.tabId, leaf.leafId, normalizedTitle, leaf.worktreeId)) {
      throw new Error('runtime_unavailable')
    }
    return { handle, tabId: leaf.tabId, leafId: leaf.leafId, title: normalizedTitle }
  }
}
