import { OrcaRuntimeWithWaitForLeafPtyId } from '../view/renderer-terminal-snapshot'
import type { RuntimeTerminalFocus } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type {
  RuntimeTerminalReveal,
  TerminalPaneRevealTarget
} from '../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { tablessPaneOf } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyPaneOf } from '../surface/pty-pane-query'
import { getLatestPtyTitle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { copySleepingAgentLaunchConfig } from '../launch/runtime-agent-launch-resolution'
import type { OrcaRuntimeWithBuildPtyTerminalSummary as PtyTerminalSummaryMethods } from '../query/pty-terminal-summary'

export abstract class OrcaRuntimeWithFocusTerminal extends OrcaRuntimeWithWaitForLeafPtyId {
  protected abstract getPtyManualTitle(
    ...args: Parameters<PtyTerminalSummaryMethods['getPtyManualTitle']>
  ): ReturnType<PtyTerminalSummaryMethods['getPtyManualTitle']>

  /** Asking to see a tabless terminal is what gives it a tab, under the pane key it already has. */
  private openTablessTerminal(pty: RuntimePtyWorktreeRecord): Promise<LayoutApplyReply> | null {
    const pane = this.paneOfPty(pty).tabId === null ? tablessPaneOf(pty.ptyId) : null
    if (!pane) {
      return null
    }
    const title = this.getPtyManualTitle(pty)
    return this.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: this.tabWorkspaceOf(pty),
      tabId: pane.tabId,
      leafId: pane.leafId,
      ...(title ? { title } : {}),
      adopt: {
        ptyId: pty.ptyId,
        ...(pty.incarnationId ? { incarnationId: pty.incarnationId } : {})
      }
    })
  }

  async focusTerminal(
    handle: string,
    options: { navigateHost?: boolean } = {}
  ): Promise<RuntimeTerminalFocus> {
    const navigateHost = options.navigateHost !== false
    const livePtyIdentity = (): RuntimeTerminalFocus => {
      const live = this.getLivePtyForHandle(handle)
      if (!live?.pty.connected) {
        throw new Error('terminal_exited')
      }
      return {
        handle,
        tabId: this.paneOfPty(live.pty).tabId ?? live.record.tabId,
        worktreeId: live.pty.worktreeId,
        navigated: false
      }
    }
    const liveLeafIdentity = (): RuntimeTerminalFocus => {
      this.assertGraphReady()
      const { leaf: current } = this.getLiveLeafForHandle(handle)
      return {
        handle,
        tabId: current.tabId,
        worktreeId: current.worktreeId,
        navigated: false
      }
    }

    const pty = this.getLivePtyForHandle(handle)
    if (pty) {
      if (!pty.pty.connected) {
        throw new Error('terminal_exited')
      }
      const opening = this.openTablessTerminal(pty.pty)
      const opened = opening && (await opening)
      if (opened && !opened.ok) {
        throw new Error(opened.code)
      }
      if (!navigateHost || !this.notifier?.revealTerminalSession) {
        return {
          handle,
          tabId: this.paneOfPty(pty.pty).tabId ?? pty.record.tabId,
          worktreeId: pty.pty.worktreeId,
          navigated: false
        }
      }
      // Coalesce concurrent host navigations: only the latest full reveal claims navigated.
      return this.terminalFocusNavigationCoalescer.run({
        key: handle,
        resolveSuperseded: (completed) =>
          completed ? { ...completed, navigated: false } : livePtyIdentity(),
        run: async (ctx) => {
          const live = this.getLivePtyForHandle(handle)
          if (!live?.pty.connected) {
            throw new Error('terminal_exited')
          }
          if (!ctx.isCurrent()) {
            return {
              handle,
              tabId: this.paneOfPty(live.pty).tabId ?? live.record.tabId,
              worktreeId: live.pty.worktreeId,
              navigated: false
            }
          }
          const notifier = this.notifier
          if (!notifier?.revealTerminalSession) {
            return {
              handle,
              tabId: this.paneOfPty(live.pty).tabId ?? live.record.tabId,
              worktreeId: live.pty.worktreeId,
              navigated: false
            }
          }
          const recorded = this.paneOfPty(live.pty)
          const parsedPaneKey = parsePaneKey(recorded.paneKey ?? '')
          const revealed = await notifier.revealTerminalSession(this.tabWorkspaceOf(live.pty), {
            ptyId: live.pty.ptyId,
            title:
              this.getPtyManualTitle(live.pty) ??
              getLatestPtyTitle(this.getPtyDisplayRecord(live.pty)),
            ...(live.pty.launchConfig
              ? { launchConfig: copySleepingAgentLaunchConfig(live.pty.launchConfig) }
              : {}),
            ...(live.pty.launchToken ? { launchToken: live.pty.launchToken } : {}),
            ...(live.pty.launchAgent ? { launchAgent: live.pty.launchAgent } : {}),
            ...(recorded.tabId !== null ? { tabId: recorded.tabId } : {}),
            ...(parsedPaneKey ? { leafId: parsedPaneKey.leafId } : {})
          })
          // A notifier that answers nothing is not a confirmed reveal, as with focusTerminal.
          if (!revealed || !ctx.isCurrent() || this.notifier !== notifier) {
            return {
              handle,
              tabId: revealed?.tabId ?? this.paneOfPty(live.pty).tabId ?? live.record.tabId,
              worktreeId: live.pty.worktreeId,
              navigated: false
            }
          }
          return {
            handle,
            tabId: revealed.tabId,
            worktreeId: live.pty.worktreeId,
            navigated: true
          }
        }
      })
    }
    this.assertGraphReady()
    const { leaf } = this.getLiveLeafForHandle(handle)
    if (!navigateHost) {
      return {
        handle,
        tabId: leaf.tabId,
        worktreeId: leaf.worktreeId,
        navigated: false
      }
    }
    if (!this.notifier?.focusTerminal) {
      return {
        handle,
        tabId: leaf.tabId,
        worktreeId: leaf.worktreeId,
        navigated: false
      }
    }
    return this.terminalFocusNavigationCoalescer.run({
      key: handle,
      resolveSuperseded: (completed) =>
        completed ? { ...completed, navigated: false } : liveLeafIdentity(),
      run: async (ctx) => {
        this.assertGraphReady()
        const { leaf: liveLeaf } = this.getLiveLeafForHandle(handle)
        if (!ctx.isCurrent()) {
          return {
            handle,
            tabId: liveLeaf.tabId,
            worktreeId: liveLeaf.worktreeId,
            navigated: false
          }
        }
        const notifier = this.notifier
        if (!notifier?.focusTerminal) {
          return {
            handle,
            tabId: liveLeaf.tabId,
            worktreeId: liveLeaf.worktreeId,
            navigated: false
          }
        }
        // Only a send the window took counts; a refused one, or a notifier that reports nothing,
        // is not a navigation, as with activateWorktree.
        const sent = notifier.focusTerminal(liveLeaf.tabId, liveLeaf.worktreeId, liveLeaf.leafId)
        if (sent !== true || !ctx.isCurrent() || this.notifier !== notifier) {
          return {
            handle,
            tabId: liveLeaf.tabId,
            worktreeId: liveLeaf.worktreeId,
            navigated: false
          }
        }
        return {
          handle,
          tabId: liveLeaf.tabId,
          worktreeId: liveLeaf.worktreeId,
          navigated: true
        }
      }
    })
  }

  async revealTerminalPane(target: TerminalPaneRevealTarget): Promise<RuntimeTerminalReveal> {
    const notifier = this.notifier
    if (!notifier?.revealTerminalPane) {
      throw new Error('renderer_unavailable')
    }
    return { ...target, navigated: await notifier.revealTerminalPane(target) }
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
