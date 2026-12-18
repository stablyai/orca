import { useEffect } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { loadMobileNativeChatDrafts } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import { queueMobileNativeChatOfflineSend } from '../session/native-chat/composer/delivery/mobile-native-chat-offline-sends'
import { mobileNativeChatScopeKey } from '../session/native-chat/conversation/mobile-native-chat-scope-key'
import { finishShortcutSend, useOpenedShortcutSend } from './pending-shortcut-sends'

type HomeTab = { id: string }

/** Puts a Shortcut's message in the bot's Home Chat queue, which sends it once the chat can, in order
 *  behind anything already waiting, and keeps it there while the computer is offline. */
export function useShortcutSendIntoHomeChat<T extends HomeTab>(args: {
  hostId: string | null | undefined
  executionHost: string | undefined
  worktreeId: string
  botId: string | undefined
  homeTab: T | undefined
  activeSessionTabId: string | null | undefined
  switchSessionTab: (tab: T) => void
}): void {
  const { hostId, executionHost, worktreeId, botId, homeTab, activeSessionTabId } = args
  const { switchSessionTab } = args
  const send = useOpenedShortcutSend(hostId, executionHost ?? LOCAL_EXECUTION_HOST_ID, botId)
  useEffect(() => {
    if (!send || !hostId || !homeTab) {
      return
    }
    let live = true
    // The saved queue loads first, so this send joins it rather than being overwritten by it.
    void loadMobileNativeChatDrafts(hostId, worktreeId).then((loaded) => {
      const scope = mobileNativeChatScopeKey(hostId, worktreeId, homeTab.id)
      if (!live || !loaded || !scope) {
        return
      }
      queueMobileNativeChatOfflineSend(scope, {
        text: send.text,
        images: [],
        files: [],
        skills: [],
        skillOrigin: null
      })
      finishShortcutSend(send.id)
      if (activeSessionTabId !== homeTab.id) {
        switchSessionTab(homeTab)
      }
    })
    return () => {
      live = false
    }
  }, [activeSessionTabId, homeTab, hostId, send, switchSessionTab, worktreeId])
}
