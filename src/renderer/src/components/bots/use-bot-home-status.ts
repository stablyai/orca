// An agent's Home as its reader's status counts it: status rows of other people's chats and workers
// that reached this window are left out (`useBotOthersWorkScope`); the Home's own tabs stay as they are.
import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useBotGroups } from '@/lib/bot-group-list'
import { useBotOthersWorkScope } from '@/lib/bot-own-work'
import type { BotRef } from '@/lib/bot-hosts'
import { useNow } from '@/lib/window-activity/use-now'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { selectWorktreeTitleActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { selectWorktreeAgentActivitySummary } from '@/components/sidebar/workspace-card/activity/worktree-agent-activity-summary'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import {
  botGroupMemberChats,
  rankBotHomeStatusWithGroupEntries
} from '../../../../shared/bots/bot-group-status'
import { rankBotHomeStatus } from '../../../../shared/bots/bot-row-status'
import { selectLiveAgentStatusEntriesForWorktree } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { rankBotFeedHomeStatus, useBotHomeFeedAgentStatusEntries } from './bot-feed-home-status'

const EMPTY_GROUP_ENTRIES: readonly AgentStatusEntry[] = []

/** Bot home status from its local workspace, where live work outranks a prior failure in another chat. */
export function useBotWorkspaceActivityStatus(homeWorkspaceId: string): WorktreeStatus {
  return useAppStore((state) =>
    rankBotHomeStatus(
      selectWorktreeTitleActivityStatus(state, homeWorkspaceId),
      selectWorktreeAgentActivitySummary(state, homeWorkspaceId)
    )
  )
}

/** The Home workspace's status; while another person's row is live there, the reader's own rows'. */
export function useBotHomeStatus(
  bot: BotRef,
  homeWorkspaceId: string,
  options?: { readonly skipHostReads?: boolean }
): WorktreeStatus {
  const skipHostReads = options?.skipHostReads === true
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const ownedHere = isWorkspaceOwnedByThisWindow(homeWorkspaceId, bot.hostId, ownershipSnapshot)
  const scope = useBotOthersWorkScope(skipHostReads || !ownedHere ? null : bot)
  const groups = useBotGroups(!skipHostReads)
  const groupPaneKeys = useMemo(
    () =>
      skipHostReads || !ownedHere
        ? []
        : botGroupMemberChats(
            bot.id,
            groups.filter((group) => group.hostId === bot.hostId)
          ).map((chat) => chat.paneKey),
    [skipHostReads, ownedHere, bot.id, bot.hostId, groups]
  )
  const selectGroupEntries = useShallow(
    (agentStatusByPaneKey: ReadonlyMap<string, AgentStatusEntry>) =>
      groupPaneKeys.flatMap((paneKey) => {
        const entry = agentStatusByPaneKey.get(paneKey)
        return entry ? [entry] : []
      })
  )
  const groupEntries = useAppStoreKeyWhen(
    ownedHere && groupPaneKeys.length > 0,
    'agentStatusByPaneKey',
    selectGroupEntries,
    EMPTY_GROUP_ENTRIES
  )
  const now = useNow(60_000, ownedHere && groupPaneKeys.length > 0)
  const status = useBotWorkspaceActivityStatus(homeWorkspaceId)
  const feedEntries = useBotHomeFeedAgentStatusEntries(bot, homeWorkspaceId, !ownedHere)
  const localEntries = useAppStore((state) =>
    selectLiveAgentStatusEntriesForWorktree(state, homeWorkspaceId)
  )
  const titleStatus = useAppStore((state) =>
    selectWorktreeTitleActivityStatus(state, homeWorkspaceId)
  )
  // Ranked for bot rows over terminal titles, from the reader's rows alone.
  if (ownedHere) {
    return rankBotHomeStatusWithGroupEntries({
      localEntries,
      groupEntries,
      scope,
      titleStatus,
      baseStatus: status,
      now
    })
  }
  return rankBotFeedHomeStatus(localEntries, feedEntries, scope, status, titleStatus)
}
