import { useAppStore } from '@/store/index'
import { hasNativeChatPendingAttachment } from '@/store/native-chat/attachments/native-chat-pending-attachment-scopes'
import type { NativeChatPendingAttachmentChips } from './native-chat-session-attachment-drop'

// A slow upload can finish after the user has moved on, so a late attach leaves the front app alone.
const ACTIVATE_AFTER_DROP_MS = 5_000

/** For one drop: brings Orca to the front when its first file attaches, if the user opted in. */
export function activateWindowOnceAttached(): () => void {
  const droppedAt = performance.now()
  let handled = false
  return () => {
    if (handled) {
      return
    }
    handled = true
    if (
      useAppStore.getState().settings?.nativeChatActivateOnFileDrop === true &&
      performance.now() - droppedAt <= ACTIVATE_AFTER_DROP_MS
    ) {
      window.api.ui.activateWindow()
    }
  }
}

/** Every owner's intake ends in one of these two. */
export function reportAttachedChips(
  chips: NativeChatPendingAttachmentChips,
  onAttached: (() => void) | undefined
): NativeChatPendingAttachmentChips {
  if (!onAttached) {
    return chips
  }
  const has = chips.has ?? hasNativeChatPendingAttachment
  return {
    ...chips,
    resolve: (...args) => {
      const attached = chips.resolve(...args)
      if (attached) {
        onAttached()
      }
      return attached
    },
    attachReferences: (references, options) => {
      // While an IME is composing this returns true even for a chip the user already removed.
      const wanted = references.some(({ id }) => has(id))
      const attached = chips.attachReferences(references, options)
      if (attached && wanted) {
        onAttached()
      }
      return attached
    }
  }
}
