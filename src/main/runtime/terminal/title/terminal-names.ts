import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import type { MainLayoutRenames } from '../../session-tabs/layout/main-layout-renames'
import type { PublishedHeadlessTabs } from '../../session-tabs/layout/published-headless-tabs'
import type { SavedHeadlessTabs } from '../../session-tabs/layout/saved-headless-tabs'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type {
  RuntimeTerminalRename,
  RuntimeTerminalSetPaneTitle
} from '#shared/terminal/runtime/runtime-terminal-contracts'

export type TerminalNamesHost = {
  getNotifier(): RuntimeNotifier | null
  getLeaves(): ReadonlyMap<string, RuntimeLeafRecord>
  getLivePtyForHandle(
    handle: string
  ): { pty: RuntimePtyWorktreeRecord; record: { tabId: string } } | null
  getLiveLeafForHandle(handle: string): { leaf: RuntimeLeafRecord }
  assertGraphReady(): void
  hasAuthoritativeWindow(): boolean
  paneOfPty(pty: RuntimePtyWorktreeRecord): { tabId: string | null }
  touchMobileSessionSnapshotsForPty(ptyId: string): void
}

/** Names a terminal's tab or one of its panes, wherever the tab is kept. */
export class TerminalNames {
  constructor(
    private readonly host: TerminalNamesHost,
    private readonly layoutRenames: MainLayoutRenames,
    private readonly savedHeadlessTabs: SavedHeadlessTabs,
    private readonly publishedHeadlessTabs: PublishedHeadlessTabs
  ) {}

  private get notifier(): RuntimeNotifier | null {
    return this.host.getNotifier()
  }

  async rename(handle: string, title: string | null): Promise<RuntimeTerminalRename> {
    // A terminal main owns is renamed in main's layout, with or without a window.
    const mainRename = await this.layoutRenames.renameTerminal(handle, title)
    if (mainRename) {
      return mainRename
    }
    // As the tab rename in the window: the name is stored trimmed, a blank one resets it.
    const customTitle = title?.trim() || null
    const pty = this.host.getLivePtyForHandle(handle)
    if (pty) {
      // Keep manual names out of process-title evidence or they read as the shell reclaiming the pane (#20626).
      pty.pty.manualTitle = customTitle
      const recordedTabId = (): string | null => this.host.paneOfPty(pty.pty).tabId
      this.host.touchMobileSessionSnapshotsForPty(pty.pty.ptyId)
      const list = pty.pty.worktreeId
      if (!windowOwns(list)) {
        // A teammate's own terminal is named in their workspace, headless as on a paired server.
        const tabId = recordedTabId() ?? pty.record.tabId
        if (tabId) {
          this.publishUnrenderedTerminalTitle(list, tabId, customTitle)
        }
        return { handle, tabId, title }
      }
      const tabIdForTitle = !this.notifier ? recordedTabId() : null
      if (tabIdForTitle) {
        this.publishUnrenderedTerminalTitle(pty.pty.worktreeId, tabIdForTitle, customTitle)
      }
      for (const leaf of this.host.getLeaves().values()) {
        if (leaf.ptyId === pty.pty.ptyId) {
          this.notifier?.renameTerminal(leaf.tabId, customTitle, leaf.worktreeId)
          return { handle, tabId: leaf.tabId, title }
        }
      }
      const tabId = recordedTabId() ?? pty.record.tabId
      // A window without this pane cannot publish the rename for paired clients.
      if (this.notifier && tabId) {
        this.publishUnrenderedTerminalTitle(pty.pty.worktreeId, tabId, customTitle)
        this.notifier.renameTerminal(tabId, customTitle, list)
      }
      return { handle, tabId, title }
    }
    this.host.assertGraphReady()
    const { leaf } = this.host.getLiveLeafForHandle(handle)
    this.notifier?.renameTerminal(leaf.tabId, customTitle, leaf.worktreeId)
    return { handle, tabId: leaf.tabId, title }
  }

  private publishUnrenderedTerminalTitle(
    worktreeId: string,
    tabId: string,
    customTitle: string | null
  ): void {
    this.savedHeadlessTabs.setTitle(worktreeId, tabId, customTitle)
    this.publishedHeadlessTabs.setProps(worktreeId, tabId, {
      customTitle,
      ...(customTitle === null
        ? { title: this.savedHeadlessTabs.titleWithoutCustomName(worktreeId, tabId) }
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
    // A pane main owns is named in main's layout, with or without a window.
    const mainTitle = await this.layoutRenames.setPaneTitle(handle, title, assertActive)
    if (mainTitle) {
      return mainTitle
    }
    const { leaf } = this.host.getLiveLeafForHandle(handle)
    if (!this.host.hasAuthoritativeWindow() || !this.notifier) {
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
