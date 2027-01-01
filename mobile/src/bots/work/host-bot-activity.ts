import {
  botPreviewSignal,
  type BotPreviewFacts,
  type BotPreviewSignal
} from '#shared/bots/sidebar/bot-collapsed-preview'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { botLatestTurn, restsOnFailedTurn } from '#shared/bots/sidebar/bot-search-status'
import type { RuntimeWorktreeAgentRow } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import {
  getWorktreeDotStatus,
  getWorktreeStatus
} from '../../worktree/workspace-list/workspace-list-ordering'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileBotRowFacts } from '../host-bot-row-facts'

/** Not one gone quiet too long to count, which the host's verdict on it says; older hosts send none. */
function stillWorks({ state, activity }: RuntimeWorktreeAgentRow): boolean {
  const shown = activity?.listed ? activity.status : null
  return state === 'working' && shown !== 'idle' && shown !== 'unverifiable'
}

/** A listed bot's Agent Activity rank: what it shows the owner, Needs you items counted, and nothing
 *  live for a down host. As on the desktop, Hide sleeping hides a quiet bot, and Hide failed one resting on a failed turn, unless it is open. */
export function hostBotActivity({
  preview,
  line,
  offline,
  rows,
  own,
  homeRow,
  workers,
  pairedServerAsk,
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
  homeRow: Worktree
  workers: readonly Worktree[]
  /** A paired server's prompt waits in its Home chat. */
  pairedServerAsk: boolean
  agents: readonly RuntimeWorktreeAgentRow[]
}): { signal: BotPreviewSignal; asleep: boolean; failed: boolean } {
  const itemsNeedYou = pairedServerAsk || (line.itemsNeedingYou ?? 0) > 0
  const signal = offline
    ? null
    : botPreviewSignal(itemsNeedYou ? { ...preview, attention: true } : preview)
  const open = rows.some(({ row }) => row.isActive)
  const homeKey = line.chatSessionId ? chatPaneKey(line.chatSessionId) : null
  const others = new Set([...line.links, ...(line.chats ?? [])].map(({ paneKey }) => paneKey))
  const { failed } = botLatestTurn(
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
        // A workspace's dot is failed while another of its agents still works; the host's plain status
        // isn't, and leaves out agents gone quiet too long to count.
        workerStatuses: [
          ...workers.flatMap((worker) => [getWorktreeDotStatus(worker), getWorktreeStatus(worker)]),
          // The home's also counts other people's agents, so one of the reader's must be working.
          ...(agents.some(stillWorks) ? [getWorktreeStatus(homeRow)] : [])
        ]
      })
  }
}
