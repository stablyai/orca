import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  isPinnedWorktreeRow,
  isWorkspaceItemRow,
  workspaceRowIdentity,
  workspaceRowKey
} from '../listing/renderable-rows'
import type {
  ProjectBotChatRow,
  ProjectBotHeaderBinding,
  ProjectBotHeaderRow,
  RenderRow
} from '../listing/render-row'
import type {
  PinnedWorktreeDisplayPolicy,
  ProjectWindowMarkerRow,
  WorktreeRow
} from '#shared/sidebar-list/row-types'

export type BoundProjectBotHeaderRow = ProjectBotHeaderRow & {
  projectBot: ProjectBotHeaderBinding
}

export type RenderedWorkspaceRow = Pick<WorktreeRow, 'worktree' | 'repo' | 'rowKey'> & {
  /** Present when this rendered row is a Project Bot home bound to its Project header. */
  projectBot?: Bot
  /** Present when this rendered row is a surfaced non-Home Project Bot sub-chat row. */
  projectBotChat?: { bot: Bot; chat: BotChatTreeChat; isActive: boolean }
}

export function projectBotHeaderToRenderedWorkspaceRow(
  row: BoundProjectBotHeaderRow
): RenderedWorkspaceRow {
  return {
    worktree: {
      ...getFolderWorkspaceWorktree(row.projectBot.home),
      hostId: row.projectBot.bot.hostId
    },
    repo: undefined,
    rowKey: row.key,
    projectBot: row.projectBot.bot
  }
}

export function projectBotChatToRenderedWorkspaceRow(row: ProjectBotChatRow): RenderedWorkspaceRow {
  return {
    worktree: {
      ...getFolderWorkspaceWorktree(row.home),
      id: row.key,
      hostId: row.bot.hostId
    },
    repo: undefined,
    rowKey: row.key,
    projectBotChat: { bot: row.bot, chat: row.chat, isActive: row.isActive }
  }
}

export function forEachRenderedWorkspaceRow(
  rows: readonly RenderRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy,
  visitItem: (row: WorktreeRow) => void,
  visitFolderWorkspace: (row: Extract<RenderRow, { type: 'folder-workspace' }>) => void,
  visitProjectMarker?: (row: ProjectWindowMarkerRow) => void,
  visitProjectBot?: (row: BoundProjectBotHeaderRow) => void,
  visitProjectBotChat?: (row: ProjectBotChatRow) => void
): void {
  let nonPinnedIdentities: Set<string> | null = null
  if (pinnedDisplayPolicy !== 'single-location') {
    let hasPinned = false
    for (const row of rows) {
      if (isWorkspaceItemRow(row) && isPinnedWorktreeRow(row)) {
        hasPinned = true
        break
      }
    }
    if (hasPinned) {
      nonPinnedIdentities = new Set<string>()
      for (const row of rows) {
        if (isWorkspaceItemRow(row) && !isPinnedWorktreeRow(row)) {
          nonPinnedIdentities.add(workspaceRowIdentity(row))
        }
      }
    }
  }

  const emitted = new Set<string>()
  for (const row of rows) {
    if (isWorkspaceItemRow(row)) {
      const identity = workspaceRowIdentity(row)
      if (
        nonPinnedIdentities !== null &&
        isPinnedWorktreeRow(row) &&
        nonPinnedIdentities.has(identity)
      ) {
        continue
      }
      if (emitted.has(identity)) {
        continue
      }
      emitted.add(identity)
      if (row.type === 'item') {
        visitItem(row)
      } else {
        visitFolderWorkspace(row)
      }
    } else if (row.type === 'header' && row.projectBot && visitProjectBot) {
      const identity = composeWorktreeHostIdentity(
        row.projectBot.bot.hostId,
        folderWorkspaceKey(row.projectBot.home.id)
      )
      if (emitted.has(identity)) {
        continue
      }
      emitted.add(identity)
      visitProjectBot({ ...row, projectBot: row.projectBot })
    } else if (row.type === 'project-bot-chat' && visitProjectBotChat) {
      const identity = composeWorktreeHostIdentity(row.bot.hostId, row.key)
      if (emitted.has(identity)) {
        continue
      }
      emitted.add(identity)
      visitProjectBotChat(row)
    } else if (row.type === 'project-window-marker' && visitProjectMarker) {
      visitProjectMarker(row)
    }
  }
}

export function getRenderedWorkspaceRowsInSidebarOrder(
  rows: readonly RenderRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): RenderedWorkspaceRow[] {
  const renderedRows: RenderedWorkspaceRow[] = []
  forEachRenderedWorkspaceRow(
    rows,
    pinnedDisplayPolicy,
    (row) => {
      renderedRows.push({ worktree: row.worktree, repo: row.repo, rowKey: row.rowKey })
    },
    (row) => {
      renderedRows.push({
        worktree: getFolderWorkspaceWorktree(row.folderWorkspace),
        repo: undefined,
        rowKey: workspaceRowKey(row)
      })
    },
    undefined,
    (row) => {
      renderedRows.push(projectBotHeaderToRenderedWorkspaceRow(row))
    },
    (row) => {
      renderedRows.push(projectBotChatToRenderedWorkspaceRow(row))
    }
  )
  return renderedRows
}
