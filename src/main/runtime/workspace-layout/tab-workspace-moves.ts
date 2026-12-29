import { movesWholeTab } from '#shared/workspace-layout/commands/workspace-layout-whole-tab-move'
import { leafIdsOf } from '#shared/workspace-layout/commands/workspace-layout-command-steps'
import type {
  CommandOf,
  LayoutApplyReply,
  LayoutRefusalCode
} from '#shared/workspace-layout/workspace-layout-command-types'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { paneKeyOf, type LayoutTab } from '#shared/workspace-layout/workspace-layout-model'
import { isPaneSettling, rehomeMovedPanes } from '../terminal/identity/moved-tab-rehome'
import type {
  LayoutCommandRunOptions,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'
import type { WorkspaceLayoutsDeps } from './workspace-layouts-contract'

type WorkspaceMove = CommandOf<'moveTabToWorkspace'>

export function wholeTabMoveOf(command: WindowLayoutCommand): WorkspaceMove | null {
  return command.type === 'moveTabToWorkspace' && movesWholeTab(command) ? command : null
}

export type SavedTabReads = {
  tabOf(workspace: string, tabId: string): LayoutTab | undefined
  activeGroupOf(workspace: string): string | undefined
}

/** A person's move of a running tab: what runs in it changes workspace with its layout, or neither does. */
export class TabWorkspaceMoves {
  constructor(
    private readonly deps: WorkspaceLayoutsDeps,
    private readonly layouts: SavedTabReads
  ) {}

  async apply(
    command: WorkspaceMove,
    run: LayoutCommandRunOptions | undefined,
    write: (command: WorkspaceMove, run: LayoutCommandRunOptions) => Promise<LayoutApplyReply>
  ): Promise<LayoutApplyReply> {
    const { workspace: from, toWorkspace: to } = command
    const tabId = command.tabs[0]!.tabId
    const tab = this.layouts.tabOf(from, tabId)
    if (!tab) {
      return { ok: false, code: 'tab_not_found' }
    }
    const refusal = this.refusal(command, tab)
    if (refusal) {
      return { ok: false, code: refusal }
    }
    const chat = tab.kind === 'agent-session' ? tab.entityId : null
    if (chat) {
      const moved = await this.moveChat(chat, from, to)
      if (moved !== 'moved') {
        return { ok: false, code: moved === 'busy' ? 'tab_busy' : 'other_partition' }
      }
    }
    let refused: LayoutRefusalCode | null = null
    // A write can fail and still keep the new layout, so only its own undo says it went back.
    let landed = false
    try {
      const reply = await write(this.placed(command, tab), {
        ...run,
        admit: (partitions) => {
          const current = this.layouts.tabOf(from, tabId)
          refused = current ? this.refusal(command, current) : 'tab_not_found'
          return !refused && (run?.admit?.(partitions) ?? true)
        },
        onTabMoved: (moved) => {
          landed = true
          rehomeMovedPanes(this.owners(), moved, to)
          return () => {
            landed = false
            rehomeMovedPanes(this.owners(), moved, from)
          }
        }
      })
      return refused ? { ok: false, code: refused } : reply
    } finally {
      if (!landed && chat) {
        await this.moveChat(chat, to, from).catch((error: unknown) =>
          console.warn('[layout] a chat that did not move kept its new workspace:', error)
        )
      }
    }
  }

  private refusal(
    { workspace: from, toWorkspace: to }: WorkspaceMove,
    tab: LayoutTab
  ): LayoutRefusalCode | null {
    const { catalog, records, restarts, sessions, window } = this.deps
    const target = catalog.resolveWorkspaceIdentity(to)
    if (!catalog.worktreeCatalog.fromId(to) || window.windowOwnership.isArchivedWorkspace(target)) {
      return 'workspace_not_found'
    }
    if (window.windowOwnership.isBotHomeTab(catalog.resolveWorkspaceIdentity(from), tab)) {
      return 'tab_stays'
    }
    const settling =
      tab.kind === 'terminal' &&
      leafIdsOf(tab).some((leafId) =>
        isPaneSettling({ records, restarts: restarts() }, from, paneKeyOf(tab.entityId, leafId))
      )
    return settling ||
      sessions.isRemovingTabWorkspace(from, tab.id) ||
      sessions.isRemovingTabWorkspace(to, tab.id)
      ? 'tab_busy'
      : null
  }

  private folderOf(workspace: string): string | undefined {
    const { catalog, host } = this.deps
    const folderId = folderIdOfSelector(workspace)
    return folderId
      ? host.store?.getFolderWorkspaces().find(({ id }) => id === folderId)?.folderPath
      : catalog.worktreeCatalog.fromId(workspace)?.path
  }

  /** A restarted terminal opens where it was, not in the folder of the workspace showing it. */
  private placed(command: WorkspaceMove, tab: LayoutTab): WorkspaceMove {
    const [move] = command.tabs
    const groupId = command.groupId ?? this.layouts.activeGroupOf(command.toWorkspace)
    const placed = groupId ? { ...command, groupId } : command
    const folder = this.folderOf(command.workspace)
    return tab.kind === 'terminal' && !tab.terminal.startupCwd && folder
      ? { ...placed, tabs: [{ ...move!, startupCwd: folder }] }
      : placed
  }

  private moveChat(sessionId: string, from: string, to: string) {
    return this.deps.chats().workspaceChatRecords.moveChat(sessionId, from, to)
  }

  private owners(): Parameters<typeof rehomeMovedPanes>[0] {
    const { records, registry, orchestration, restarts } = this.deps
    return { records, registry: registry(), orchestration, restarts: restarts() }
  }
}
