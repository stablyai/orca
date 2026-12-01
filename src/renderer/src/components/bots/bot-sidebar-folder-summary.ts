import type { Bot } from '../../../../shared/bot-types'
import {
  botPreviewSignal,
  rankBotsForPreview,
  type BotPreviewFacts
} from '../../../../shared/bots/bot-collapsed-preview'
import {
  getBotSidebarFolderPathIds,
  getBotSidebarFolderPlacement,
  indexBotSidebarFolders,
  type BotSidebarFolderPlacements,
  type BotSidebarFolders
} from '../../../../shared/bots/bot-sidebar-folders'

export type BotSidebarFolderSummary = {
  memberCount: number
  workingCount: number
  attentionCount: number
  unreadCount: number
  bots: BotSidebarFolderSummaryBot[]
}

export type BotSidebarFolderSummaryBot = Pick<
  Bot,
  'id' | 'hostId' | 'name' | 'avatar' | 'avatarColor' | 'avatarOutfit'
>

type FolderFacts = BotPreviewFacts & { bot: BotSidebarFolderSummaryBot }

/** Folder totals include every bot placed in the folder or one of its subfolders. */
export function summarizeBotSidebarFolders(
  folders: BotSidebarFolders,
  placements: BotSidebarFolderPlacements,
  factsByEntryKey: ReadonlyMap<string, FolderFacts>
): ReadonlyMap<string, BotSidebarFolderSummary> {
  const summaries = new Map<string, BotSidebarFolderSummary>(
    folders.map((folder) => [
      folder.id,
      { memberCount: 0, workingCount: 0, attentionCount: 0, unreadCount: 0, bots: [] }
    ])
  )
  const foldersById = indexBotSidebarFolders(folders)
  const factsByFolder = new Map<string, FolderFacts[]>()
  for (const [entryKey, facts] of factsByEntryKey) {
    const folderId = getBotSidebarFolderPlacement(placements[entryKey], foldersById)
    if (typeof folderId !== 'string') {
      continue
    }
    for (const id of getBotSidebarFolderPathIds(folders, folderId)) {
      const summary = summaries.get(id)
      if (!summary) {
        continue
      }
      summary.memberCount += 1
      const members = factsByFolder.get(id) ?? []
      members.push(facts)
      factsByFolder.set(id, members)
      if (botPreviewSignal(facts) === 'attention') {
        summary.attentionCount += 1
      }
      if (facts.unread) {
        summary.unreadCount += 1
      }
      if (facts.status === 'working' || facts.status === 'monitoring') {
        summary.workingCount += 1
      }
    }
  }
  for (const [folderId, facts] of factsByFolder) {
    const summary = summaries.get(folderId)
    if (summary) {
      summary.bots = rankBotsForPreview(facts).map(({ bot }) => bot)
    }
  }
  return summaries
}
