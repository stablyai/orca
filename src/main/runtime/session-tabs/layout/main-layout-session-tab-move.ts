// COMPAT(session-tabs-clients): translates session.tabs moves into layout commands; remove once no supported client (phone or older desktop) speaks session.tabs.
// Move main-owned tabs through layout commands so every view follows main without a window relay.
import type {
  RuntimeMobileSessionTabMove,
  RuntimeMobileSessionTabMoveResult,
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LoadedWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { translateSessionTabMove } from '../../../../shared/workspace-layout/old-client/old-client-method-translation'
import { resolveSessionTabRow } from '../../../../shared/workspace-layout/old-client/old-client-session-tab-rows'
import {
  projectSessionTabs,
  type ProjectedSessionTabs
} from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import type { MainSurfaces } from '../../terminal/surface/main-surfaces-contract'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type {
  CommandOf,
  LayoutApplyReply
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { isPaneColumnSplitDropNoOp } from '../../../../shared/workspace-layout/tab-groups/pane-column-split-drop-no-op'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import { selectMobileSessionTab } from './mobile-session-tab-selection'

export type MainLayoutTabMovesHost = {
  mainSurfaces(): MainSurfaces['started']
  readWorkspace(worktreeId: string): WorkspaceLayout | undefined
  toClientTabs(snapshot: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsResult
  applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  getSnapshot(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  publish(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
}

/** An older client's tab moves, made in the layout main holds. */
export class MainLayoutTabMoves {
  constructor(private readonly host: MainLayoutTabMovesHost) {}

  /** The tab main's layout lists a row under (a chat row's id is not its tab's), if it holds it. */
  tabOfRow(worktreeId: string, rowId: string | undefined): string | undefined {
    const workspace = rowId ? this.host.readWorkspace(worktreeId) : undefined
    return workspace && rowId ? resolveSessionTabRow(workspace, rowId)?.tab.id : undefined
  }

  /** Validate moves against rows the client saw; retain refusal codes. Null leaves unowned workspaces on the legacy path. */
  async move(
    worktreeId: string,
    shown: RuntimeMobileSessionTabsSnapshot,
    move: RuntimeMobileSessionTabMove
  ): Promise<RuntimeMobileSessionTabMoveResult | null> {
    if (!this.host.mainSurfaces()?.ownsWorkspace(worktreeId)) {
      return null
    }
    const workspace = this.host.readWorkspace(worktreeId)
    if (!workspace) {
      throw new Error('tab_not_found')
    }
    const translation = translateSessionTabMove(
      worktreeId,
      workspace,
      this.host.toClientTabs(shown),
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
      const reply = await this.host.applyLayoutCommand(command)
      if (!reply.ok) {
        throw new Error(reply.code === 'group_not_found' ? 'target_group_not_found' : reply.code)
      }
      if (command.type === 'splitGroup' && reply.result.groupId) {
        this.selectSplitTab(worktreeId, workspace, command.tabId)
      }
    }
    return move.kind === 'split' ? { moved: true, noOp: skippedSplit } : { moved: true }
  }

  /** As the window's drop: the split tab is selected, and its new group is the active one. */
  private selectSplitTab(worktreeId: string, workspace: WorkspaceLayout, tabId: string): void {
    const held = this.host.getSnapshot(worktreeId)
    const rows = held?.tabs.filter(
      (row) => resolveSessionTabRow(workspace, row.id)?.tab.id === tabId
    )
    const moved = rows?.find((row) => row.isActive) ?? rows?.[0]
    if (!held || !moved) {
      return
    }
    this.host.publish(
      worktreeId,
      selectMobileSessionTab({ ...held, snapshotVersion: held.snapshotVersion + 1 }, moved)
    )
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
