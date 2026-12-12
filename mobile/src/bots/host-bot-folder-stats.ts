import { botStatusNeedsAttention } from '../../../src/shared/bots/bot-collapsed-preview'
import {
  getBotSidebarFolderPathIds,
  type BotSidebarFolderState
} from '../../../src/shared/bots/bot-sidebar-folders'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { DrawnBotEntry } from './host-bot-entries'
import { mobileBotRowNeedsYou } from './mobile-bot-row-line'

export type MobileBotFolderStats = {
  /** Bots anywhere below this folder, counted once each. */
  memberCount: number
  /** What waits on the owner below this folder: items, asks and permission workers. */
  attentionCount: number
  /** Bots below this folder that are working or monitoring now. */
  workingCount: number
  /** Bots below this folder with unread messages. */
  unreadCount: number
}

export type MobileBotFolderPath = {
  /** The folder and its ancestors, nearest first. */
  ids: string[]
  /** The folder names from the root down, e.g. "Work / Mobile". */
  text: string
}

/** Projects saved folder placements and the rolled-up facts a folded folder row shows. */
export function buildMobileBotFolderView(
  entries: readonly DrawnBotEntry[],
  folderState: BotSidebarFolderState,
  now: number
): {
  placements: Record<string, string | null>
  pathOf: (entryKey: string) => MobileBotFolderPath | null
  stats: Map<string, MobileBotFolderStats>
} {
  const placements: Record<string, string | null> = {}
  const localPrefix = `${LOCAL_EXECUTION_HOST_ID}/`
  for (const [key, folderId] of Object.entries(folderState.placements)) {
    if (key.startsWith(localPrefix) && folderId !== undefined) {
      placements[key] = folderId
    }
  }
  const foldersById = new Map(folderState.folders.map((folder) => [folder.id, folder]))
  const pathOf = (entryKey: string): MobileBotFolderPath | null => {
    const folderId = placements[entryKey]
    if (typeof folderId !== 'string' || !foldersById.has(folderId)) {
      return null
    }
    const ids = getBotSidebarFolderPathIds(folderState.folders, folderId)
    const text = ids
      .toReversed()
      .map((id) => foldersById.get(id)?.name)
      .filter((name): name is string => Boolean(name))
      .join(' / ')
    return ids.length > 0 && text ? { ids, text } : null
  }
  const stats = new Map<string, MobileBotFolderStats & { bots: Set<string> }>()
  for (const entry of entries) {
    if (entry.entry.kind !== 'bot') {
      continue
    }
    const path = pathOf(entry.hostKey)
    if (!path) {
      continue
    }
    const { preview } = entry
    const needsYou = preview
      ? Math.max(
          mobileBotRowNeedsYou(preview.needs.line, preview.needs.agents, now),
          preview.attention || botStatusNeedsAttention(preview.status) ? 1 : 0
        )
      : 0
    for (const folderId of path.ids) {
      let folder = stats.get(folderId)
      if (!folder) {
        folder = {
          bots: new Set(),
          memberCount: 0,
          attentionCount: 0,
          workingCount: 0,
          unreadCount: 0
        }
        stats.set(folderId, folder)
      }
      if (folder.bots.has(entry.hostKey)) {
        continue
      }
      folder.bots.add(entry.hostKey)
      folder.memberCount += 1
      folder.attentionCount += needsYou
      if (preview?.status === 'working' || preview?.status === 'monitoring') {
        folder.workingCount += 1
      }
      if (preview?.unread) {
        folder.unreadCount += 1
      }
    }
  }
  return { placements, pathOf, stats }
}
