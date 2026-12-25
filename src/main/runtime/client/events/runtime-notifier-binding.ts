import type { AgentHookNotice } from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { RuntimeNotifier } from './runtime-notifier-contract'
import { NativeChatLaunchDraftOwner } from '../../agent-session/launch/native-chat-launch-draft-owner'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { OrcaRuntimeWithPtyController } from '../../terminal/lifecycle/orca-runtime-pty-controller'
import {
  guardDesktopSurface,
  guardWindowRelays,
  setWindowPtyRelayLists,
  type WindowRelayLists
} from './window-relay-guard'
import { setRuntimeDesktopSurfaceGate } from '../../construction/runtime-desktop-surface'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'

/** A workspace, or a terminal whose tabs' workspace is its holder's list. */
export type WindowTarget = string | Pick<RuntimePtyWorktreeRecord, 'worktreeId'>

export abstract class RuntimeNotifierBinding extends OrcaRuntimeWithPtyController {
  private readonly nativeChatLaunchDraftOwner = new NativeChatLaunchDraftOwner({
    getHandle: (handle) => this.handles.get(handle),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    tabWorkspaceOf: (pty) => this.tabWorkspaceOf(pty),
    paneOf: (pty) => this.paneOfPty(pty)
  })

  protected resolveNativeChatLaunchDraftOwner(
    handle: string
  ): { tabId: string; worktreeId: string } | null {
    return this.nativeChatLaunchDraftOwner.resolve(handle)
  }

  setNotifier(notifier: RuntimeNotifier | null): void {
    const lists = this.windowRelayLists()
    this.notifier = notifier ? guardWindowRelays(notifier, lists) : null
    setRuntimeDesktopSurfaceGate(notifier ? (surface) => guardDesktopSurface(surface, lists) : null)
    setWindowPtyRelayLists(notifier ? lists : null)
    if (notifier) {
      this.repositoryForkBackfill.start()
      queueMicrotask(() => this.retrySleptMailboxWakes())
    }
  }

  /** The CLI hooks notice, for the window showing this terminal. */
  sendAgentHookNotice = (ptyId: string, notice: AgentHookNotice): void => {
    this.notifier?.agentHookNotice?.(ptyId, notice)
  }

  /** The window's notifier for a workspace's tabs, or a terminal's; none for a teammate's own
   *  workspace, which no window shows. */
  protected windowNotifierFor(of: WindowTarget): RuntimeNotifier | null {
    return windowOwns(this.tabWorkspaceOf(of)) ? this.notifier : null
  }

  /** The workspace whose tabs a target is: itself, or the one a terminal is filed under. */
  protected tabWorkspaceOf(of: WindowTarget): string {
    return typeof of === 'string' ? of : of.worktreeId
  }

  /** A live terminal's record, for where its facts go (`isOwnerPty`). */
  ptyRecordOf(
    ptyId: string
  ): Pick<RuntimePtyWorktreeRecord, 'worktreeId' | 'title' | 'manualTitle'> | undefined {
    return this.ptysById.get(ptyId)
  }

  protected abstract getPtyRecordForPaneKey(paneKey: string): RuntimePtyWorktreeRecord | null

  /** The terminal a pane's status is about, live or kept after it ended, for where it goes. */
  ptyOfStatusPane(paneKey: string): Pick<RuntimePtyWorktreeRecord, 'ptyId' | 'worktreeId'> | null {
    const bound = this.getPtyRecordForPaneKey(paneKey)
    if (bound) {
      return bound
    }
    // Retired/re-filed PTYs leave live layout bindings while their records remain in ptysById.
    const parsed = parsePaneKey(paneKey)
    let fallback: RuntimePtyWorktreeRecord | null = null
    for (const pty of this.ptysById.values()) {
      if (
        pty.paneKey === paneKey ||
        (parsed && parsePaneKey(pty.paneKey ?? '')?.leafId === parsed.leafId)
      ) {
        if (pty.connected) {
          return pty
        }
        fallback = pty
      }
    }
    return fallback
  }

  protected countTerminalSideEffectConsumingClientEventListeners(): number {
    return this.clientEvents.countTerminalSideEffectConsumers()
  }

  /** What the window guard reads to tell a teammate's own workspace's PTYs, pages and tabs. */
  protected windowRelayLists(): WindowRelayLists {
    return {
      heldPty: (ptyId) => this.isTeammatePtyId(ptyId),
      heldPage: (browserPageId) => {
        const registry = getRuntimeBrowserPageRegistry(this)
        const page = registry.getPage(browserPageId)
        // Filed under a teammate's own workspace, or theirs while it starts.
        return page ? !windowOwns(page.workspaceId) : registry.heldBy(browserPageId) !== null
      }
    }
  }
}
