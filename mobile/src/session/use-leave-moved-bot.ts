import { useRouter } from 'expo-router'
import { useEffect, useRef } from 'react'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { useHostBotsEntry } from '../bots/core/host-bot-store'
import { hostRouteWithNotice } from '../host-route-notice'

/** Leaves the home of a bot that was on its way to another computer and is not listed here any more. */
export function useLeaveMovedBot(
  hostId: string | undefined,
  hostKey: string | null,
  worktreeId: string
): void {
  const router = useRouter()
  const bots = useHostBotsEntry(hostKey)?.bots
  const movingHome = useRef<string | null>(null)
  useEffect(() => {
    const bot = bots?.find(
      ({ folderWorkspaceId }) => folderWorkspaceKey(folderWorkspaceId) === worktreeId
    )
    if (bot) {
      movingHome.current = bot.movingTo ? worktreeId : null
    } else if (bots && hostId && movingHome.current === worktreeId) {
      movingHome.current = null
      router.dismissTo(hostRouteWithNotice(hostId, 'bot-moved'))
    }
  }, [bots, hostId, router, worktreeId])
}
