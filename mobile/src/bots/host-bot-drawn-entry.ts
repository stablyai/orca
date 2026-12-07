import type { BotSidebarEntryActivity } from '../../../src/shared/bots/bot-sidebar-view'
import type { Section, WorkspaceListItem } from '../worktree/workspace-list/workspace-list-types'

/** One bot or group of one host, drawn, before the one list arranges them. */
export type DrawnBotEntry = {
  /** Its row key across hosts, as the desktop keys it (`botSidebarEntryKey`). */
  key: string
  entry:
    | { kind: 'bot'; bot: { name: string; paused: boolean } }
    | { kind: 'group'; group: { name: string }; memberKeys: readonly string[] }
  items: WorkspaceListItem[]
  preview?: NonNullable<Section['botPreview']>[number]
  activity: BotSidebarEntryActivity
  /** Its agents or any workspace it lists are working or asking now, so a capped list keeps it. */
  live: boolean
}
