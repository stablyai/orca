import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useEffect } from 'react'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { useHostBotsEntry } from '../bots/core/host-bot-store'
import { hostRouteWithNotice } from '../host-route-notice'
import { mobileNativeChatHoldsUnsent } from './native-chat/composer/drafts/mobile-native-chat-unsent'

/** Leaves the home of a bot that another computer has now, as its own computer says. Where something unsent is
 *  in one of its chats it stays, and only then it answers true. */
export function useLeaveMovedBot(
  { hostId, worktreeId }: { hostId: string | undefined; worktreeId: string },
  hostKey: string | null,
  tabs: readonly { id: string }[],
  itemsInFront: boolean
): boolean {
  const router = useRouter()
  const isGone =
    useHostBotsEntry(hostKey)?.movedHomes?.some((id) => folderWorkspaceKey(id) === worktreeId) ===
    true
  const stays =
    isGone &&
    hostId !== undefined &&
    tabs.some(({ id }) => mobileNativeChatHoldsUnsent({ hostId, worktreeId }, id))
  const leave = useCallback(() => {
    if (isGone && !stays && hostId) {
      router.dismissTo(hostRouteWithNotice(hostId, 'bot-moved'))
    }
  }, [hostId, isGone, router, stays])
  // Not under another screen, which would close with it. Coming back to it leaves it then.
  useFocusEffect(leave)
  useEffect(() => {
    if (itemsInFront) {
      leave()
    }
  }, [itemsInFront, leave])
  return stays
}
