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
import type { WorkspaceChatRecords } from '../session-tabs/chat/workspace-chat-records'
import type { WorkspaceLayoutsDeps } from './workspace-layouts-contract'

type WorkspaceMove = CommandOf<'moveTabToWorkspace'>

export function wholeTabMoveOf(command: WindowLayoutCommand): WorkspaceMove | null {
  return command.type === 'moveTabToWorkspace' && movesWholeTab(command) ? command : null
}

export function workspaceTakesTabs(
  { catalog, window }: Pick<WorkspaceLayoutsDeps, 'catalog' | 'window'>,
  workspace: string
): boolean {
  return (
    Boolean(catalog.worktreeCatalog.fromId(workspace)) &&
    !window.windowOwnership.isArchivedWorkspace(catalog.resolveWorkspaceIdentity(workspace))
  )
}

export type SavedTabReads = {
  tabOf(workspace: string, tabId: string): LayoutTab | undefined
  activeGroupOf(workspace: string): string | undefined
}

/** A person's move of a running tab: what runs in it changes workspace with its layout, or neither does. */
export class TabWorkspaceMoves {
  /** The last move of each chat: a second one must see where the first left it. */
  private readonly movingChats = new Map<string, Promise<unknown>>()

  constructor(
    private readonly deps: WorkspaceLayoutsDeps,
    private readonly layouts: SavedTabReads
  ) {}

  apply(...move: Parameters<TabWorkspaceMoves['move']>): Promise<LayoutApplyReply> {
    const [{ workspace, tabs }] = move
    const tab = this.layouts.tabOf(workspace, tabs[0]!.tabId)
    if (tab?.kind !== 'agent-session') {
      return this.move(...move)
    }
    const chat = tab.entityId
    const moved = (this.movingChats.get(chat) ?? Promise.resolve()).then(() => this.move(...move))
    const settled = moved
      .catch(() => {})
      .then(() => {
        if (this.movingChats.get(chat) === settled) {
          this.movingChats.delete(chat)
        }
      })
    this.movingChats.set(chat, settled)
    return moved
  }

  private async move(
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
    let refused: LayoutRefusalCode | null = null
    // A write can fail and still keep the new layout, so only its own undo says it went back.
    let landed = false
    let recorded: Awaited<ReturnType<TabWorkspaceMoves['moveChat']>> | null = null
    try {
      // A write that throws may still have moved the record.
      const onWriting = () => {
        recorded = 'moved'
      }
      recorded = chat ? await this.moveChat(chat, from, to, onWriting) : 'already-there'
      if (recorded === 'busy' || recorded === 'elsewhere') {
        return { ok: false, code: recorded === 'busy' ? 'tab_busy' : 'other_partition' }
      }
      const reply = await write(this.placed(command, tab), {
        ...run,
        admit: (partitions) => {
          const current = this.layouts.tabOf(from, tabId)
          refused = current ? this.refusal(command, current) : 'tab_not_found'
          return !refused && (run?.admit?.(partitions) ?? true)
        },
        onTabMoved: (moved) => {
          landed = true
          const fromInstanceId = this.deps.catalog.worktreeCatalog.fromId(from)?.instanceId ?? null
          const toInstanceId = this.deps.catalog.worktreeCatalog.fromId(to)?.instanceId ?? null
          rehomeMovedPanes(this.owners(), moved, to, toInstanceId)
          return () => {
            landed = false
            rehomeMovedPanes(this.owners(), moved, from, fromInstanceId)
          }
        }
      })
      return refused ? { ok: false, code: refused } : reply
    } finally {
      if (!landed && chat && recorded === 'moved') {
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
    if (!workspaceTakesTabs(this.deps, to)) {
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

  private moveChat(...move: Parameters<WorkspaceChatRecords['moveChat']>) {
    return this.deps.chats().workspaceChatRecords.moveChat(...move)
  }

  private owners(): Parameters<typeof rehomeMovedPanes>[0] {
    const { records, registry, orchestration, restarts } = this.deps
    return { records, registry: registry(), orchestration, restarts: restarts() }
  }
}
