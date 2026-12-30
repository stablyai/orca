// The stage 2 entry points of the ownership service: tab windows and the commands that touch split workspaces.

import { normalizeWorkspaceSessionKeyToWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import { getWorktreeIdFromHostIdentity } from '#shared/worktree/host-qualified-identity'
import { remoteLayoutView } from './window-group-remote-projection'
import {
  isTabWindowClaims,
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import type {
  GroupWindowClaim,
  WindowClaim,
  WindowWorkspaceRef,
  WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { movesAcrossGroupOwners } from '../../../shared/workspace-layout/client-views/workspace-layout-cross-owner-moves'
import type {
  ClaimOptions,
  ClaimResult,
  ClaimTarget,
  OtherWindowTabOverview,
  TabClaimItem,
  TabsMoveRequest,
  TransferReason
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  ownerOfGroup,
  type WorkspaceShare
} from '../../../shared/window-ownership/window-group-claims'
import {
  layoutGroupsVisibility,
  type LayoutClientVisibility
} from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import {
  noClaimChange,
  runCommit,
  type GroupLayoutCommand,
  type GroupTransferContext
} from './window-group-commit'
import {
  ownerOfTab,
  ownershipLevelsOf,
  ptyTabResolver,
  shareOf,
  pruneMissingGroupClaims,
  settledGroupLayouts,
  splitByWorkspaceOf,
  windowsDrawing
} from './window-group-ownership'
import {
  editorTabOfFile,
  openedTabElsewhere
} from '../../../shared/window-ownership/window-group-layout-moves'
import type { MoveRequest } from './window-arrival-front'
import { executeGroupRelease } from './window-group-release'
import { executeSplitWorkspaceCommand, splitAnchorOf } from './window-group-routing'
import { executeTabsMove } from './window-group-transfer'
import { listOtherWindowTabsOf } from './window-hidden-tabs-overview'
import { tabWindowTabsOf, type TabWindowTabs } from './window-tab-window-tabs'
import { layoutReaderOf } from './window-ownership-commit'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { MainHeldPtyInputSegment } from '../terminal/pty/pty-window-holder-bridge'
import { deliverLateHeldPtyInput } from './window-ownership-pty-binding'
import type { WindowOwnershipState } from './window-ownership-state'
import { executeClaimMutationReconcile } from './window-ownership-transfer'

export class WindowGroupOwnership {
  /** Set by the runtime: a layout command's workspace key → its identity. */
  resolveLayoutWorkspace: (workspaceKey: string) => WorkspaceIdentity | null = () => null
  private lastSplitBroadcast = ''

  constructor(
    private readonly state: WindowOwnershipState,
    private readonly deps: {
      readonly getPorts: () => WindowOwnershipPorts
      readonly quiesceTimeoutMs: number
      readonly targetReadyTimeoutMs: number
      readonly enqueueMutation: (task: () => Promise<void>) => Promise<void>
    }
  ) {
    state.readWorkspace = (ws) => layoutReaderOf(this.ports())(ws)
  }

  isTransferring = (ws: WorkspaceIdentity): boolean => this.state.isTransferring(ws)

  /** What `windowKey` draws of a workspace: all, none, or some of its groups. */
  shareOf(windowKey: string, ws: WorkspaceIdentity): WorkspaceShare {
    return shareOf(this.state, (key) => this.read(key), windowKey, ws)
  }

  /** Skip host lookups for unrelated workspaces. Matching keys still need the exact host. */
  remoteView(
    workspaceKey: string,
    resolve: (key: string) => WorkspaceIdentity,
    layout?: WorkspaceLayout
  ) {
    if (!this.hasTabWindows()) {
      return undefined
    }
    const key = normalizeWorkspaceSessionKeyToWorkspaceId(workspaceKey)
    for (const ws of this.state.appliedGroups.keys()) {
      if (getWorktreeIdFromHostIdentity(ws) === key) {
        return remoteLayoutView(this.state, resolve(workspaceKey), layout)
      }
    }
    return undefined
  }

  /** A claimed group's window, else the workspace's owner. */
  ownerOfGroup(ws: WorkspaceIdentity, groupId: string): string {
    return ownerOfGroup(ownershipLevelsOf(this.state), ws, groupId)
  }

  /** The window drawing a tab; reads the layout only when the workspace has a claimed group. */
  ownerOfTab(ws: WorkspaceIdentity, tabId: string | null | undefined): string {
    return ownerOfTab(this.state, this.state.readWorkspace, ws, tabId ?? undefined)
  }

  /** The window drawing a bound PTY's pane; the workspace's owner unless its tab is in a tab window. */
  ownerOfPty(ptyId: string): string | undefined {
    const ws = this.state.workspaceByPty.get(ptyId)
    if (ws === undefined) {
      return undefined
    }
    const tabId = this.state.appliedGroups.has(ws)
      ? ptyTabResolver(this.state, this.read(ws))(ptyId)
      : undefined
    return ownerOfTab(this.state, (key) => this.read(key), ws, tabId)
  }

  deliverLateHeldInput(
    ptyId: string,
    segs: readonly MainHeldPtyInputSegment[],
    allowed: ReadonlySet<WorkspaceIdentity>
  ): void {
    deliverLateHeldPtyInput(
      this.state,
      this.ports(),
      (id) => this.ownerOfPty(id),
      ptyId,
      segs,
      allowed
    )
  }

  /** The window drawing the browser tab that shows a page (the extension's page lookup). */
  ownerOfBrowserPage(ws: WorkspaceIdentity, browserPageId: string): string {
    const layout = this.state.appliedGroups.has(ws) ? this.read(ws) : undefined
    const browserTab = layout?.browserTabs?.find(
      (tab) => tab.id === browserPageId || tab.pageIds?.includes(browserPageId) === true
    )
    const tab = browserTab && layout?.tabs.find((entry) => entry.entityId === browserTab.id)
    return ownerOfTab(this.state, (key) => this.read(key), ws, tab?.id)
  }

  /** The window showing a file, so opening it again focuses that window's tab. */
  ownerOfFile(
    ws: WorkspaceIdentity,
    file: { filePath: string; runtimeEnvironmentId?: string | null }
  ): string {
    const layout = this.state.appliedGroups.has(ws) ? this.read(ws) : undefined
    const tabId = layout ? editorTabOfFile(layout, file) : undefined
    return ownerOfTab(this.state, (key) => this.read(key), ws, tabId)
  }

  /** Every window drawing part of the workspace: its owner first, then its tab windows. */
  windowsDrawing = (ws: WorkspaceIdentity): string[] => windowsDrawing(this.state, ws)

  /** True while some group of the workspace is in a tab window. */
  isSplitWorkspace(ws: WorkspaceIdentity): boolean {
    return this.state.appliedGroups.has(ws)
  }

  hasNonMainClaim(ws: WorkspaceIdentity): boolean {
    return this.state.applied.has(ws) || this.state.appliedGroups.has(ws)
  }

  nonMainWorkspaceKeySets(): readonly Iterable<WorkspaceIdentity>[] {
    return [this.state.applied.keys(), this.state.appliedGroups.keys()]
  }

  /** A tab window's tabs and the one it shows (the Window menu's Move Tab needs more than one). */
  tabWindowTabs(windowKey: string): TabWindowTabs | undefined {
    return tabWindowTabsOf(this.state, this.ports(), windowKey)
  }

  /** Cross-window overview for Cmd+J: tabs in split workspaces drawn by other windows. */
  listOtherWindowTabs(
    askingWindowKey: string,
    alsoIn?: readonly WindowWorkspaceRef[]
  ): OtherWindowTabOverview[] {
    return listOtherWindowTabsOf(this.state, this.ports(), askingWindowKey, alsoIn)
  }

  private ownerVisibility(ws: WorkspaceIdentity, layout: WorkspaceLayout): LayoutClientVisibility {
    const share = this.shareOf(this.state.applied.get(ws) ?? MAIN_WINDOW_KEY, ws)
    return share.kind === 'all'
      ? { tab: () => true }
      : layoutGroupsVisibility(layout, share.kind === 'groups' ? share.groupIds : new Set())
  }

  /** True while any tab window is open: its title follows the tab it shows, which view saves change. */
  hasTabWindows(): boolean {
    return this.state.appliedGroups.size > 0
  }

  isTabWindow(windowKey: string): boolean {
    const claims = this.state.claimsByWindow.get(windowKey)
    return claims !== undefined && isTabWindowClaims(claims)
  }

  /** Pop one tab out into a new tab window, or move it into a window of its workspace. */
  claimTab(item: TabClaimItem, target: ClaimTarget, opts: ClaimOptions): Promise<ClaimResult> {
    return this.moveTabs({ ...item, tabIds: [item.tabId], target }, opts)
  }

  /** Tabs of one workspace into its window or one of its tab windows. */
  moveTabs(
    request: Omit<TabsMoveRequest, 'target'> & { readonly target: ClaimTarget; asGroup?: true },
    opts: ClaimOptions
  ): Promise<ClaimResult> {
    return executeTabsMove(this.ctx(), { ...request, opts })
  }

  claimGroup(
    item: GroupWindowClaim,
    target: ClaimTarget,
    opts: ClaimOptions
  ): Promise<ClaimResult> {
    const ws = workspaceIdentityOf(item.hostId, item.workspaceKey)
    const group = this.ports()
      .layout.readWorkspace?.(ws)
      ?.groups.find((g) => g.id === item.groupId)
    return this.moveTabs({ ...item, tabIds: group?.tabOrder ?? [], target, asGroup: true }, opts)
  }

  /** Release one group or every claim of a tab window; runs inside the service's mutation queue. */
  async releaseNow(
    windowKey: string,
    item: WindowClaim | undefined,
    reason: TransferReason,
    skipQuiesce: boolean,
    beforeCommit?: () => boolean,
    move?: MoveRequest
  ): Promise<boolean> {
    if (item && item.kind !== 'group') {
      return false
    }
    return await executeGroupRelease(this.ctx(), {
      windowKey,
      item,
      reason,
      skipQuiesce,
      beforeCommit,
      move
    })
  }

  /**
   * Routes a command from a window or client on a split workspace: a tab moving across owners runs
   * as a transfer, and a group split beside a claimed group joins its claim. Null when neither applies.
   */
  routeLayoutCommand(
    command: GroupLayoutCommand,
    visibility?: LayoutClientVisibility
  ): Promise<LayoutApplyReply> | null {
    if (this.state.appliedGroups.size === 0) {
      return null
    }
    const ws = this.resolveLayoutWorkspace(command.workspace)
    const anchorWs =
      command.type === 'moveTabToWorkspace' ? this.resolveLayoutWorkspace(command.toWorkspace) : ws
    const anchor = splitAnchorOf(command)
    const splitsClaimed =
      anchor !== undefined &&
      anchorWs !== null &&
      this.state.appliedGroups.get(anchorWs)?.has(anchor) === true
    const isSplit = ws !== null && this.state.appliedGroups.has(ws)
    const layout = ws && (isSplit || splitsClaimed) ? this.read(ws) : undefined
    if (!ws || !layout) {
      return null
    }
    // A file or room another window shows is not opened twice. A sender with no window
    // (the CLI, agents, phones) opens into the owner's groups, so the owner's share is its view.
    const elsewhere =
      command.type === 'openEditorTab' || command.type === 'openRoomTab'
        ? openedTabElsewhere(layout, command, (visibility ?? this.ownerVisibility(ws, layout)).tab)
        : undefined
    if (elsewhere) {
      // Bots open rooms too, so main raises nothing for one: a person's window selects the tab itself.
      if (command.type === 'openEditorTab') {
        this.ports().windows.focusWindow(this.ownerOfTab(ws, elsewhere), 'focus')
      }
      return Promise.resolve({ ok: true, result: { tabId: elsewhere } })
    }
    const levels = ownershipLevelsOf(this.state)
    const crosses =
      isSplit &&
      movesAcrossGroupOwners(
        { workspaces: { [command.workspace]: layout } },
        command,
        (workspaceKey, groupId) =>
          ownerOfGroup(levels, this.resolveLayoutWorkspace(workspaceKey) ?? ws, groupId)
      )
    return crosses || splitsClaimed
      ? executeSplitWorkspaceCommand(
          this.ctx(),
          ws,
          command,
          visibility,
          crosses,
          anchorWs ?? undefined
        )
      : null
  }

  /**
   * After a layout write: drop claims on groups that left the layout (a tab window left with none
   * closes), and tell every window when a claimed group's tabs changed. User-rate only.
   */
  noteLayoutCommitted(): void {
    if (this.state.appliedGroups.size === 0 || this.state.frozenForQuit) {
      return
    }
    const layouts = this.settledLayouts()
    if (
      pruneMissingGroupClaims(this.state.currentWindowClaims(), layouts).affectedWindowKeys.length
    ) {
      void this.deps.enqueueMutation(() =>
        executeClaimMutationReconcile({
          state: this.state,
          ports: this.ports(),
          mutate: (current) => pruneMissingGroupClaims(current, this.settledLayouts()),
          reason: 'item-gone',
          quiesceTimeoutMs: this.deps.quiesceTimeoutMs
        }).then(() => {})
      )
      return
    }
    // A layout read late (a restored host) can leave PTYs bound by workspace: hand them to their tab's window.
    const stale = [...layouts.keys()].filter((ws) => this.hasStaleHolders(ws))
    if (stale.length > 0) {
      void this.deps.enqueueMutation(async () => {
        for (const ws of stale) {
          const held = { byPty: new Map(), delivered: new Set<string>() }
          await runCommit(this.ctx(), ws, null, noClaimChange, held, 'claim')
        }
      })
    }
    const split = JSON.stringify(splitByWorkspaceOf(this.state, (ws) => this.read(ws)))
    if (split !== this.lastSplitBroadcast) {
      this.lastSplitBroadcast = split
      // Refresh Window menu enablement and titles when a tab window's tab list changes while focused.
      this.state.publishStateChanged(this.ports())
    }
  }

  private hasStaleHolders(ws: WorkspaceIdentity): boolean {
    for (const ptyId of this.state.ptysByWorkspace.get(ws) ?? []) {
      const holder = this.state.holderByPty.get(ptyId)
      if (holder !== undefined && holder !== this.ownerOfPty(ptyId)) {
        return true
      }
    }
    return false
  }

  private settledLayouts = () =>
    settledGroupLayouts(this.state, (ws) => this.ports().layout.hasLayoutPartition?.(ws))

  /** The one layout reader; a commit inside a layout write points it at the written layout. */
  private read(ws: WorkspaceIdentity): WorkspaceLayout | undefined {
    return this.state.readWorkspace(ws)
  }

  private ports(): WindowOwnershipPorts {
    return this.deps.getPorts()
  }

  private ctx(): GroupTransferContext {
    return {
      state: this.state,
      ports: this.ports(),
      quiesceTimeoutMs: this.deps.quiesceTimeoutMs,
      targetReadyTimeoutMs: this.deps.targetReadyTimeoutMs
    }
  }
}
