import { useEffect, useState } from 'react'
import type { MobileSessionController } from './use-mobile-session-controller'
import { loadMobileNativeChatDrafts } from './native-chat/composer/drafts/mobile-native-chat-draft-persistence'

export function useMobileSavedPromptInsertion(controller: MobileSessionController) {
  const { hostId, worktreeId, showQuickCommands, nativeChatController: chat } = controller
  const [loadedScope, setLoadedScope] = useState<string | null>(null)
  const scope = chat.chatDraftKey
  useEffect(() => {
    if (!showQuickCommands || !scope || !hostId) {
      return
    }
    let live = true
    // Hydrate before editing so insertion cannot replace a saved draft still being read.
    void loadMobileNativeChatDrafts(hostId, worktreeId).then((loaded) => {
      if (live && loaded) {
        setLoadedScope(scope)
      }
    })
    return () => {
      live = false
    }
  }, [hostId, worktreeId, scope, showQuickCommands])

  if (
    !showQuickCommands ||
    !scope ||
    loadedScope !== scope ||
    !chat.showNativeChat ||
    !chat.sessionViewReady ||
    controller.nativeChatOverlayInputLockReason ||
    chat.nativeChatQuestion ||
    chat.nativeChatAsk ||
    chat.nativeChatPermission
  ) {
    return undefined
  }
  return (prompt: string): boolean => {
    if (!prompt.trim()) {
      return false
    }
    chat.setChatComposerText((current) => (current ? `${current}\n\n${prompt}` : prompt))
    return true
  }
}
