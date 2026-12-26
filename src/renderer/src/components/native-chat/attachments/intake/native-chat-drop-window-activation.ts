import { useAppStore } from '@/store/index'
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

/** Every owner's intake ends in one of these two, which are true only when a file really attached. */
export function reportAttachedChips(
  chips: NativeChatPendingAttachmentChips,
  onAttached: (() => void) | undefined
): NativeChatPendingAttachmentChips {
  if (!onAttached) {
    return chips
  }
  const report = (attached: boolean): boolean => {
    if (attached) {
      onAttached()
    }
    return attached
  }
  return {
    ...chips,
    resolve: (...args) => report(chips.resolve(...args)),
    attachReferences: (...args) => report(chips.attachReferences(...args))
  }
}
