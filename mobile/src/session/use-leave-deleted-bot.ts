import { useCallback } from 'react'
import { leaveBotItemsPage } from '../bots/items/bot-items-page-host'
import { hostStackHostRoute } from '../navigation/host-stack-navigation'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { isWorkspaceInFront } from '../navigation/workspace-in-front'

/** Leaves a deleted bot's pages: its home workspace went with it, so the host's list is next. The delete
 *  can take minutes, so whoever went elsewhere meanwhile stays there. */
export function useLeaveDeletedBot(
  hostId: string | undefined,
  worktreeId: string,
  pageKey: string
): () => void {
  const router = useRouteHandoff()
  const executionHost = useWorkspaceExecutionHost()
  return useCallback(() => {
    if (hostId && isWorkspaceInFront({ hostId, worktreeId, executionHost })) {
      leaveBotItemsPage(pageKey)
      router.replace(hostStackHostRoute(hostId))
    }
  }, [hostId, worktreeId, executionHost, pageKey, router])
}
