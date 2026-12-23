import type { AppState } from '@/store/types'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { selectLiveAgentStatusEntriesForWorktree } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
import { botGroupRoomMembers } from '../../../../shared/bots/bot-group'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import { agentStatusAuthorityObservedAt } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotRowLineChat } from '../../../../shared/bots/bot-row-line'

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

export type BotActivityInput = {
  id: string
  /** Pane keys of the bot's own chats (Home, threads, side chats), or a group's room sessions. */
  paneKeys: readonly string[]
  /** A group's newest room post, which dates its home even with no member status row left. */
  latestAt: number
  workerIds: readonly string[]
}

export type BotActivityTimes = { homeAt: number; workerAts: readonly number[] }
export const NO_BOT_ACTIVITY: ReadonlyMap<string, BotActivityTimes> = new Map()

/** When a status row last said the bot did something, on the evidence clock a reconnect cannot
 *  restamp. A session boundary (connect/resume/clear) is not a turn, so only a kept turn end counts. */
function agentEntryActivityAt(entry: AgentStatusEntry): number {
  if (entry.sessionBoundary && entry.state === 'done') {
    return entry.turnEndedAt ?? 0
  }
  return Math.max(entry.turnEndedAt ?? 0, agentStatusAuthorityObservedAt(entry))
}

/** Each entry's newest known bot event at home and in each worker workspace, by entry id. */
export const createBotActivitySelector = () =>
  createAgentStatusEpochSelector((state: AppState, inputs: readonly BotActivityInput[]) => {
    const times = new Map<string, BotActivityTimes>()
    for (const input of inputs) {
      let homeAt = input.latestAt
      for (const paneKey of input.paneKeys) {
        const entry = state.agentStatusByPaneKey.get(paneKey)
        if (entry) {
          homeAt = Math.max(homeAt, agentEntryActivityAt(entry))
        }
      }
      times.set(input.id, {
        homeAt,
        workerAts: input.workerIds.map((workerId) =>
          selectLiveAgentStatusEntriesForWorktree(state, workerId).reduce(
            (newest, entry) => Math.max(newest, agentEntryActivityAt(entry)),
            0
          )
        )
      })
    }
    return times
  })

/** The pane keys and worker workspaces whose bot events date each entry for Recent. */
export function botActivityInputs(
  entries: readonly Entry[],
  homeWorkers: readonly {
    ownChats?: readonly BotRowLineChat[]
    workers: readonly { id: string }[]
  }[]
): BotActivityInput[] {
  return entries.map((entry, index) => ({
    id: entry.id,
    paneKeys:
      entry.kind === 'bot'
        ? [
            ...(entry.bot.chatSessionId ? [chatPaneKey(entry.bot.chatSessionId)] : []),
            ...(entry.home.externalConversations ?? []).map((link) => link.paneKey),
            ...(homeWorkers[index]?.ownChats ?? []).map((chat) => chat.paneKey)
          ]
        : botGroupRoomMembers(entry.group)
            .flat()
            .map((member) => chatPaneKey(member.sessionId)),
    latestAt: entry.kind === 'group' ? (entry.group.latest?.at ?? 0) : 0,
    workerIds: homeWorkers[index]?.workers.map((worker) => worker.id) ?? []
  }))
}
