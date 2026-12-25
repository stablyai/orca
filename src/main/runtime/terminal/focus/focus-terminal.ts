import { OrcaRuntimeWithWaitForMobileTerminalSurface } from '../view/mobile-terminal-surface'
import type { PtyPaneOf } from '../surface/pty-pane-query'
import { getLatestPtyTitle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { OrcaRuntimeWithBuildPtyTerminalSummary as PtyTerminalSummaryMethods } from '../query/pty-terminal-summary'
import { TerminalNames } from '../title/terminal-names'
import { TerminalFocus } from './terminal-focus'

export abstract class OrcaRuntimeWithFocusTerminal extends OrcaRuntimeWithWaitForMobileTerminalSurface {
  protected abstract getPtyManualTitle(
    ...args: Parameters<PtyTerminalSummaryMethods['getPtyManualTitle']>
  ): ReturnType<PtyTerminalSummaryMethods['getPtyManualTitle']>

  readonly terminalFocus = new TerminalFocus({
    getLivePtyForHandle: (handle) => this.getLivePtyForHandle(handle),
    getLiveLeafForHandle: (handle) => this.getLiveLeafForHandle(handle),
    assertGraphReady: () => this.graphAuthority.assertReady(),
    paneOfPty: (pty) => this.paneOfPty(pty),
    tabWorkspaceOf: (pty) => this.tabWorkspaceOf(pty),
    titleOf: (pty) =>
      this.getPtyManualTitle(pty) ?? getLatestPtyTitle(this.terminalTitles.ptyDisplayRecord(pty)),
    getNotifier: () => this.notifier
  })

  private readonly terminalNames = new TerminalNames(
    {
      getNotifier: () => this.notifier,
      getLeaves: () => this.leaves,
      getLivePtyForHandle: (handle) => this.getLivePtyForHandle(handle),
      getLiveLeafForHandle: (handle) => this.getLiveLeafForHandle(handle),
      assertGraphReady: () => this.graphAuthority.assertReady(),
      hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
      paneOfPty: (pty) => this.paneOfPty(pty),
      touchMobileSessionSnapshotsForPty: (ptyId) => this.touchMobileSessionSnapshotsForPty(ptyId)
    },
    this.mainLayoutRenames,
    this.savedHeadlessTabs,
    this.publishedHeadlessTabs
  )

  renameTerminal(...args: Parameters<TerminalNames['rename']>) {
    return this.terminalNames.rename(...args)
  }

  setPaneTitle(...args: Parameters<TerminalNames['setPaneTitle']>) {
    return this.terminalNames.setPaneTitle(...args)
  }

  protected getPtyIdsForExplicitTabClose(worktreeId: string, tabId: string): string[] {
    return [...(this.getPtyIdsByTabForExplicitClose(worktreeId, tabId).get(tabId) ?? [])]
  }

  /** One pass over PTYs and leaves; `onlyTabId` keeps a single-tab close from grouping the rest. */
  protected getPtyIdsByTabForExplicitClose(
    worktreeId: string,
    onlyTabId?: string
  ): Map<string, Set<string>> {
    const byTab = new Map<string, Set<string>>()
    const add = (tabId: string | null | undefined, ptyId: string): void => {
      if (!tabId || (onlyTabId !== undefined && tabId !== onlyTabId)) {
        return
      }
      const ptyIds = byTab.get(tabId) ?? new Set<string>()
      ptyIds.add(ptyId)
      byTab.set(tabId, ptyIds)
    }
    // One lookup captured on first use: per-PTY `paneOfPty` would scan every main leaf for each PTY.
    let paneOf: PtyPaneOf | undefined
    for (const pty of this.ptysById.values()) {
      if (pty.connected && this.tabWorkspaceOf(pty) === worktreeId) {
        paneOf ??= this.captureTerminalPaneReader()
        add(paneOf(pty).tabId, pty.ptyId)
      }
    }
    for (const leaf of this.leaves.values()) {
      if (leaf.worktreeId === worktreeId && leaf.ptyId) {
        add(leaf.tabId, leaf.ptyId)
      }
    }
    return byTab
  }
}
