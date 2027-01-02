import { useRouter } from 'expo-router'
import { useEffect } from 'react'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { useHostBotsEntry } from '../bots/core/host-bot-store'
import { hostRouteWithNotice } from '../host-route-notice'
import { mobileNativeChatHoldsUnsent } from './native-chat/composer/drafts/mobile-native-chat-unsent'

/** Leaves the home of a bot that another computer has now, as its own computer says. Where something unsent is
 *  in one of its chats it stays, and only then it answers true. */
export function useLeaveMovedBot(
  { hostId, worktreeId }: { hostId: string | undefined; worktreeId: string },
  hostKey: string | null,
  tabs: readonly { id: string }[]
): boolean {
  const router = useRouter()
  const isGone =
    useHostBotsEntry(hostKey)?.movedHomes?.some((id) => folderWorkspaceKey(id) === worktreeId) ===
    true
  const stays =
    isGone &&
    hostId !== undefined &&
    tabs.some(({ id }) => mobileNativeChatHoldsUnsent({ hostId, worktreeId }, id))
  useEffect(() => {
    if (isGone && !stays && hostId) {
      router.dismissTo(hostRouteWithNotice(hostId, 'bot-moved'))
    }
  }, [hostId, isGone, router, stays])
  return stays
}
