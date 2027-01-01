import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { noteRequestWrite } from '../../../persistence/request-write-scope'
import type {
  AgentLaunchTabPublished,
  AgentLaunchTabPublishRequest
} from '#shared/agent-launch/contracts/agent-launch-tab-publication'
import type { AgentLaunchPlacementReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import type { AgentLaunchPaneAddress } from '#shared/agent-launch/contracts/agent-launch-pane-verdict'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { windowOwns } from '../person/person-workspace-target'

/** Where the tab landed against where the launch asked for it, as the window reports it. */
function placementFallback(
  asked: AgentLaunchTabPublishRequest['placement'],
  landed: string,
  anchored: boolean
): AgentLaunchPlacementReceipt['fallback'] {
  if (asked?.groupId !== undefined) {
    return landed === asked.groupId ? undefined : anchored ? 'anchor-group' : 'active-group'
  }
  return asked?.afterTabId !== undefined && !anchored ? 'active-group' : undefined
}

type MainLayoutLaunchTabsHost = {
  getStore(): RuntimeStore | null
  getHostIdOfTab(worktreeId: string, tabId: string): WorkspaceSessionPartitionId
  getSession(worktreeId: string): WorkspaceSessionState | null
  applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  getNotifier(): Pick<RuntimeNotifier, 'publishAgentLaunchTab'> | null
  hasAuthoritativeWindow(): boolean
}

/** A launch's early tab, written in main's layout before its agent starts and taken back when it fails. */
export class MainLayoutLaunchTabs {
  constructor(private readonly host: MainLayoutLaunchTabsHost) {}

  /** Whether main's layout holds the tab's workspace, so main writes the tab itself. */
  private ownsTab(worktreeId: string, tabId: string): boolean {
    const hostId = this.host.getHostIdOfTab(worktreeId, tabId)
    return Boolean(
      this.host.getStore()?.applyLayoutCommand && parseExecutionHostId(hostId)?.kind !== 'runtime'
    )
  }

  private groupOfTab(worktreeId: string, tabId: string): string | undefined {
    return this.host
      .getSession(worktreeId)
      ?.unifiedTabs?.[worktreeId]?.find((tab) => tab.entityId === tabId)?.groupId
  }

  /** The launch's tab in main's layout; null when main does not own it, and the caller tries the window. */
  publish(
    request: Omit<AgentLaunchTabPublishRequest, 'requestId'>
  ): Promise<AgentLaunchTabPublished> | null {
    const { worktreeId, tabId, leafId, placement } = request
    if (!this.ownsTab(worktreeId, tabId)) {
      return null
    }
    const existed = this.groupOfTab(worktreeId, tabId) !== undefined
    return this.host
      .applyLayoutCommand({
        type: 'createTerminalTab',
        workspace: worktreeId,
        tabId,
        leafId,
        viewMode: request.viewMode,
        ...(placement?.groupId ? { groupId: placement.groupId } : {}),
        ...(placement?.afterTabId ? { afterTabId: placement.afterTabId } : {}),
        creation: {
          launchAgent: request.launchAgent,
          ...(request.launchAgentCopy ? { launchAgentCopy: request.launchAgentCopy } : {})
        }
      })
      .then((reply) => {
        if (!reply.ok) {
          throw new Error(reply.code)
        }
        const landed = this.groupOfTab(worktreeId, tabId)
        if (!landed) {
          throw new Error('agent_launch_tab_unplaced')
        }
        this.showInWindow(request, { frameSeq: reply.frameSeq, created: !existed })
        // A retry naming the same tab finds it: the launch made no tab, so it takes none back.
        if (existed) {
          return { tabId, created: false, placement: { groupId: landed } }
        }
        const anchored =
          placement?.afterTabId !== undefined &&
          this.groupOfTab(worktreeId, placement.afterTabId) === landed
        const fallback = placementFallback(placement, landed, anchored)
        return {
          tabId,
          created: true,
          placement: { groupId: landed, ...(fallback ? { fallback } : {}) }
        }
      })
  }

  /** Keep window-owned launch outcome, copyable prompt and viewer rules while main owns the tab. */
  private showInWindow(
    request: Omit<AgentLaunchTabPublishRequest, 'requestId'>,
    shownByMain: NonNullable<AgentLaunchTabPublishRequest['shownByMain']>
  ): void {
    const notifier = this.host.getNotifier()
    if (!windowOwns(request.worktreeId) || !notifier || !this.host.hasAuthoritativeWindow()) {
      return
    }
    // Window display is advisory; launch never waits or fails on it.
    void notifier.publishAgentLaunchTab({ ...request, shownByMain }).catch((error: unknown) => {
      console.warn('[agent-launch] the window did not keep the launch tab main wrote', error)
    })
  }

  /** Withdraw main-owned launch panes, closing the tab for its last pane; false leaves unowned workspaces to window cleanup. */
  withdraw(pane: AgentLaunchPaneAddress): boolean {
    if (!this.ownsTab(pane.worktreeId, pane.tabId)) {
      return false
    }
    // The verdict is a report: a failed take-back leaves an idle pane, never a failed launch.
    const takingBack = this.takeBack(pane)
    // Both steps, close and its last-pane fallback, count as the withdrawing request's write.
    noteRequestWrite(takingBack)
    void takingBack.catch((error: unknown) => {
      console.warn('[agent-launch] could not take back a withdrawn launch pane', error)
    })
    return true
  }

  private async takeBack(pane: AgentLaunchPaneAddress): Promise<void> {
    const { worktreeId: workspace, tabId, leafId } = pane
    const reply = await this.host.applyLayoutCommand({
      type: 'closePane',
      workspace,
      tabId,
      leafId
    })
    // A pane close keeps a tab's last pane; that pane goes with its tab.
    if (!reply.ok && reply.code === 'last_pane') {
      await this.host.applyLayoutCommand({
        type: 'closeTabs',
        workspace,
        tabIds: [tabId],
        recordClose: 'cleanup'
      })
    }
  }
}
