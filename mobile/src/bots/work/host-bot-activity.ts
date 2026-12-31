import {
  botPreviewSignal,
  type BotPreviewFacts,
  type BotPreviewSignal
} from '#shared/bots/sidebar/bot-collapsed-preview'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { botLatestTurnFailed, restsOnFailedTurn } from '#shared/bots/sidebar/bot-search-status'
import type { RuntimeWorktreeAgentRow } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import type { MobileBotRowFacts } from '../host-bot-row-facts'

/** A listed bot's Agent Activity rank: what it shows the owner, Needs you items counted, and nothing
 *  live for a down host. As on the desktop, Hide sleeping hides a quiet bot, and Hide failed one resting on a failed turn, unless it is open. */
export function hostBotActivity({
  preview,
  line,
  offline,
  rows,
  own,
  workerStatuses,
  agents
}: {
  preview: BotPreviewFacts
  line: Pick<
    MobileBotRowFacts['line'],
    'itemsNeedingYou' | 'chatSessionId' | 'chatStartedAt' | 'links' | 'chats'
  >
  offline: string | undefined
  rows: readonly { row: { isActive?: boolean } }[]
  /** Its home's own status, without its workers'. */
  own: WorktreeStatus
  workerStatuses: readonly WorktreeStatus[]
  agents: readonly RuntimeWorktreeAgentRow[]
}): { signal: BotPreviewSignal; asleep: boolean; failed: boolean } {
  const itemsNeedYou = (line.itemsNeedingYou ?? 0) > 0
  const signal = offline
    ? null
    : botPreviewSignal(itemsNeedYou ? { ...preview, attention: true } : preview)
  const open = rows.some(({ row }) => row.isActive)
  const homeKey = line.chatSessionId ? chatPaneKey(line.chatSessionId) : null
  const others = new Set([...line.links, ...(line.chats ?? [])].map(({ paneKey }) => paneKey))
  const failed = botLatestTurnFailed(
    agents.find((row) => row.paneKey === homeKey),
    agents.filter((row) => others.has(row.paneKey)),
    line.chatStartedAt
  )
  return {
    signal,
    asleep: signal === null && !open,
    failed:
      !open &&
      restsOnFailedTurn({
        status: own,
        paused: preview.paused,
        failed,
        hostDown: Boolean(offline),
        itemsNeedYou,
        workerStatuses
      })
  }
}
