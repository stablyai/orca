import { useMemo } from 'react'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import {
  botChatTreeWorkerIsWorking,
  type BotChatTreeChat
} from '#shared/bots/chat-tree/bot-chat-tree'
import {
  botRuntimeHostToViewer,
  workspaceHostKey
} from '#shared/bots/sidebar/bot-sidebar-chat-groups'
import { botWorkspaceHostKey } from '#shared/bots/workspaces/bot-workspace-chats'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { Worktree } from '#shared/worktree/types'

/** `workspaces` (`lines`) and `allWorkspaces` (`all`), each plus the unowned ones the reader's live
 *  workers run in, so each draws as a full line and holds its chat out of "older". */
export function useBotLiveWorkerWorkspaces(
  botHostId: string,
  chats: readonly BotChatTreeChat[],
  workspaces: readonly Worktree[],
  allWorkspaces: readonly Worktree[],
  childrenOf: (line: Worktree) => readonly Worktree[]
): { lines: readonly Worktree[]; all: readonly Worktree[] } {
  const worktrees = useAllWorktrees()
  return useMemo(() => {
    const live = new Set<string>()
    for (const worker of chats.flatMap((chat) => chat.running)) {
      if (
        worker.worktreeId &&
        (worker.state === 'needs-you' ||
          worker.state === 'asking-bot' ||
          botChatTreeWorkerIsWorking(worker))
      ) {
        const host = botRuntimeHostToViewer(worker.hostId ?? LOCAL_EXECUTION_HOST_ID, botHostId)
        live.add(botWorkspaceHostKey(host, worker.worktreeId))
      }
    }
    const keyOf = (row: Worktree) => botWorkspaceHostKey(workspaceHostKey(row), row.id)
    // Listed ones include those a sidebar filter left out of `workspaces`, and every line's
    // descendants, which already draw under it.
    const listed = new Set<string>()
    const visit = (row: Worktree): void => {
      if (!listed.has(keyOf(row))) {
        listed.add(keyOf(row))
        childrenOf(row).forEach(visit)
      }
    }
    allWorkspaces.forEach(visit)
    const added = worktrees.filter(
      (row) => !row.botOwner && !row.isArchived && live.has(keyOf(row)) && !listed.has(keyOf(row))
    )
    return added.length > 0
      ? { lines: [...workspaces, ...added], all: [...allWorkspaces, ...added] }
      : { lines: workspaces, all: allWorkspaces }
  }, [botHostId, chats, workspaces, allWorkspaces, childrenOf, worktrees])
}
