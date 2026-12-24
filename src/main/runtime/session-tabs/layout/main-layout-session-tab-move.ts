// COMPAT(session-tabs-clients): translates session.tabs moves into layout commands; remove once no supported client (phone or older desktop) speaks session.tabs.
// Move main-owned tabs through layout commands so every view follows main without a window relay.
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import type {
  RuntimeMobileSessionTabMove,
  RuntimeMobileSessionTabMoveResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LoadedWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { translateSessionTabMove } from '../../../../shared/workspace-layout/old-client/old-client-method-translation'
import { resolveSessionTabRow } from '../../../../shared/workspace-layout/old-client/old-client-session-tab-rows'
import {
  projectSessionTabs,
  type ProjectedSessionTabs
} from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import { OrcaRuntimeWithMainLayoutRenames } from './main-layout-renames'
import { liveTerminalsOfTab } from '../../session-lifecycle/close/closed-tab-terminal'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { CommandOf } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { isPaneColumnSplitDropNoOp } from '../../../../shared/workspace-layout/tab-groups/pane-column-split-drop-no-op'
import { ownedSavedTabs, type EmulatorTabsHost } from '../../emulator/emulator-tabs'
import { selectMobileSessionTab } from './mobile-session-tab-selection'

export abstract class OrcaRuntimeWithMainLayoutTabMoves extends OrcaRuntimeWithMainLayoutRenames {
  protected abstract toMobileSessionTabsResult(
    ...args: Parameters<
      OrcaRuntimeWithPruneMobileSessionTabGroupLayout['toMobileSessionTabsResult']
    >
  ): ReturnType<OrcaRuntimeWithPruneMobileSessionTabGroupLayout['toMobileSessionTabsResult']>

  protected emulatorTabsHost(): EmulatorTabsHost {
    return {
      savedTabs: () => ownedSavedTabs(this.requireStore()),
      applyLayoutCommand: (command) => this.applyLayoutCommand(command),
      terminalTab: (handle) => this.showTerminal(handle)
    }
  }

  /** A closed tab's rows' live terminals, read before main's close drops their panes. */
  protected liveTerminalsOfClosedTab(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tabId: string
  ): ReturnType<typeof liveTerminalsOfTab> {
    return liveTerminalsOfTab(snapshot, tabId, (row) =>
      this.findPtyForMobileTerminalTab(worktreeId, row)
    )
  }

  /** Main's layout of a workspace, from its routed partition; undefined when main holds none. */
  protected mainLayoutWorkspace(worktreeId: string): WorkspaceLayout | undefined {
    const hostId = this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId)
    return hostId
      ? this.workspaceLayoutReads.readPartition(hostId)?.layout.workspaces[worktreeId]
      : undefined
  }

  /** The tab main's layout lists a row under (a chat row's id is not its tab's), if it holds it. */
  protected mainLayoutTabOfRow(worktreeId: string, rowId: string | undefined): string | undefined {
    const workspace = rowId ? this.mainLayoutWorkspace(worktreeId) : undefined
    return workspace && rowId ? resolveSessionTabRow(workspace, rowId)?.tab.id : undefined
  }

  /** Validate moves against rows the client saw; retain refusal codes. Null leaves unowned workspaces on the legacy path. */
  protected async moveTabInMainLayout(
    worktreeId: string,
    shown: RuntimeMobileSessionTabsSnapshot,
    move: RuntimeMobileSessionTabMove
  ): Promise<RuntimeMobileSessionTabMoveResult | null> {
    if (!startedMainTerminalSurfaces(this)?.ownsWorkspace(worktreeId)) {
      return null
    }
    const workspace = this.mainLayoutWorkspace(worktreeId)
    if (!workspace) {
      throw new Error('tab_not_found')
    }
    const translation = translateSessionTabMove(
      worktreeId,
      workspace,
      this.toMobileSessionTabsResult(shown),
      move
    )
    if (!translation.ok) {
      throw new Error(translation.code)
    }
    let skippedSplit = false
    for (const command of translation.commands) {
      if (command.type !== 'moveTab' && command.type !== 'splitGroup') {
        throw new Error('invalid_params')
      }
      if (command.type === 'splitGroup' && isSplitNoOp(workspace, command)) {
        skippedSplit = true
        continue
      }
      const reply = await this.applyLayoutCommand(command)
      if (!reply.ok) {
        throw new Error(reply.code === 'group_not_found' ? 'target_group_not_found' : reply.code)
      }
      if (command.type === 'splitGroup' && reply.result.groupId) {
        this.selectSplitTab(worktreeId, workspace, command.tabId)
      }
    }
    return skippedSplit ? { moved: true, noOp: true } : { moved: true }
  }

  /** As the window's drop: the split tab is selected, and its new group is the active one. */
  private selectSplitTab(worktreeId: string, workspace: WorkspaceLayout, tabId: string): void {
    const held = this.mobileSessionTabsByWorktree.get(worktreeId)
    const rows = held?.tabs.filter(
      (row) => resolveSessionTabRow(workspace, row.id)?.tab.id === tabId
    )
    const moved = rows?.find((row) => row.isActive) ?? rows?.[0]
    if (!held || !moved) {
      return
    }
    const stored = this.storeMobileSessionSnapshot(
      worktreeId,
      selectMobileSessionTab({ ...held, snapshotVersion: held.snapshotVersion + 1 }, moved)
    )
    this.emitMobileSessionTabsSnapshot(stored)
  }
}

export function projectLoadedSessionTabs(
  loaded: LoadedWorkspaceLayout,
  worktreeId: string
): ProjectedSessionTabs | null {
  const workspace = loaded.layout.workspaces[worktreeId]
  return workspace
    ? projectSessionTabs(worktreeId, workspace, loaded.desktopView, loaded.facts, false)
    : null
}

/** The window's no-op split (a group's last tab dropped on itself or its neighbour's facing edge). */
function isSplitNoOp(workspace: WorkspaceLayout, command: CommandOf<'splitGroup'>): boolean {
  const source = workspace.groups.find((group) => group.tabOrder.includes(command.tabId))
  return (
    !!source &&
    isPaneColumnSplitDropNoOp({
      sourceGroupId: source.id,
      targetGroupId: command.besideGroupId,
      splitDirection: command.direction,
      sourceTabCount: source.tabOrder.length,
      layout: workspace.groupLayout
    })
  )
}
