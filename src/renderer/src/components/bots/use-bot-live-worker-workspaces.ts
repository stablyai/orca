import { useMemo } from 'react'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import {
  botChatTreeWorkerIsWorking,
  type BotChatTreeChat
} from '../../../../shared/bots/bot-chat-tree'
import {
  botRuntimeHostToViewer,
  workspaceHostKey
} from '../../../../shared/bots/bot-sidebar-chat-groups'
import { botWorkspaceHostKey } from '../../../../shared/bots/bot-workspace-chats'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'

/** `workspaces` plus unowned ones the reader's live workers run in, so each draws as a full line. */
export function useBotLiveWorkerWorkspaces(
  botHostId: string,
  chats: readonly BotChatTreeChat[],
  workspaces: readonly Worktree[],
  allWorkspaces: readonly Worktree[]
): readonly Worktree[] {
  const worktrees = useAllWorktrees()
  return useMemo(() => {
    const live = new Set<string>()
    for (const worker of chats.flatMap((chat) => chat.running)) {
      if (
        worker.worktreeId &&
        (worker.state === 'needs-you' || botChatTreeWorkerIsWorking(worker))
      ) {
        const host = botRuntimeHostToViewer(worker.hostId ?? LOCAL_EXECUTION_HOST_ID, botHostId)
        live.add(botWorkspaceHostKey(host, worker.worktreeId))
      }
    }
    const keyOf = (row: Worktree) => botWorkspaceHostKey(workspaceHostKey(row), row.id)
    // Listed ones include those a sidebar filter left out of `workspaces`.
    const listed = new Set(allWorkspaces.map(keyOf))
    const added = worktrees.filter(
      (row) => !row.botOwner && !row.isArchived && live.has(keyOf(row)) && !listed.has(keyOf(row))
    )
    return added.length > 0 ? [...workspaces, ...added] : workspaces
  }, [botHostId, chats, workspaces, allWorkspaces, worktrees])
}
