import { createStringListFingerprinter } from '#shared/text/string-fingerprint'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import type { GroupHeaderRow } from '#shared/sidebar-list/row-types'

export type ProjectBotHeaderBinding = {
  projectId: string
  bot: Bot
  home: FolderWorkspace
  /** True when a surfaced non-Home sub-chat row under this header is the active tab in the bot's home. */
  subChatActive?: boolean
}

export type ProjectBotChatRow = {
  type: 'project-bot-chat'
  key: string
  projectId: string
  bot: Bot
  home: FolderWorkspace
  chat: BotChatTreeChat
  groupDepth: number
  isActive: boolean
}

export type ProjectBotReadErrorRow = {
  type: 'project-bot-read-error'
  key: string
  projectId: string
  bot: Bot
  groupDepth: number
}

export type ProjectBotHeaderRow = Extract<HostSectionRow, { type: 'header' }> & {
  projectBot?: ProjectBotHeaderBinding
}

export type RenderRow =
  | Exclude<HostSectionRow, { type: 'header' }>
  | ProjectBotHeaderRow
  | ProjectBotChatRow
  | ProjectBotReadErrorRow

export function getHeaderProjectBot(
  row: GroupHeaderRow | ProjectBotHeaderRow
): ProjectBotHeaderBinding | undefined {
  return 'projectBot' in row ? row.projectBot : undefined
}

export function getRenderRowKey(row: RenderRow): string {
  if (row.type === 'host-header') {
    return `host:${row.hostId}`
  }
  if (row.type === 'header') {
    return row.hostId ? `hdr:${row.hostId}:${row.key}` : `hdr:${row.key}`
  }
  if (row.type === 'imported-worktrees-card') {
    return `imported:${row.key}`
  }
  if (row.type === 'new-external-worktrees-inbox') {
    return `inbox:${row.key}`
  }
  if (row.type === 'pending-creation') {
    return `pending:${row.creationId}`
  }
  if (row.type === 'folder-workspace') {
    return row.key
  }
  if (row.type === 'project-window-marker') {
    return row.key
  }
  if (row.type === 'project-bot-chat' || row.type === 'project-bot-read-error') {
    return row.key
  }
  return `wt:${row.rowKey}`
}

/** Each row key's index and a fingerprint of the key list, for restoring a virtual list's measurements. */
export function buildRenderRowKeyIndex(rows: readonly RenderRow[]) {
  const rowIndexByKey = new Map<string, number>()
  const fingerprint = createStringListFingerprinter()
  for (let index = 0; index < rows.length; index += 1) {
    const key = getRenderRowKey(rows[index])
    rowIndexByKey.set(key, index)
    fingerprint.push(key)
  }
  return { rowIndexByKey, restoreSignal: fingerprint.digest() }
}
