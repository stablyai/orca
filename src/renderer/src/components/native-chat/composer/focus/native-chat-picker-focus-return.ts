import { useLayoutEffect, useRef, useState } from 'react'
import { useNativeChatShownChat } from '../../pane/ownership/use-native-chat-shown-chat'

/** After a pick, focus the composer unless an outside click already moved focus elsewhere. */
export function useNativeChatPickerFocusReturn(
  focusComposer: (() => void) | undefined,
  restoreDisappearingTrigger = false
): {
  triggerRef: React.RefObject<HTMLButtonElement | null>
  notePick: () => void
  onInteractOutside: (event: Event) => void
  onCloseAutoFocus: (event: Event) => void
} {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const picked = useRef(false)
  const interactedOutside = useRef(false)
  const [returnAfterClose, setReturnAfterClose] = useState(false)
  const shownChat = useNativeChatShownChat()
  const shownChatRef = useRef(shownChat)
  useLayoutEffect(() => {
    shownChatRef.current = shownChat
  }, [shownChat])
  useLayoutEffect(() => {
    if (!returnAfterClose) {
      return
    }
    setReturnAfterClose(false)
    const trigger = triggerRef.current
    // The closed layout may have removed More after the pane expanded.
    if (trigger?.isConnected && !trigger.closest('[inert], [aria-hidden="true"]')) {
      trigger.focus()
    } else {
      focusComposer?.()
    }
  }, [returnAfterClose, focusComposer])
  return {
    triggerRef,
    notePick: () => {
      picked.current = true
    },
    onInteractOutside: (event: Event) => {
      // Radix also reports trigger presses, which only close the surface.
      if (!(event.target instanceof Node && triggerRef.current?.contains(event.target))) {
        interactedOutside.current = true
      }
    },
    onCloseAutoFocus: (event: Event) => {
      const used = picked.current
      // Read after the click that closed it has settled its own focus.
      const focusedElsewhere =
        interactedOutside.current &&
        document.activeElement !== null &&
        document.activeElement !== document.body
      picked.current = false
      interactedOutside.current = false
      // Closed by a chat swap: the next chat claims focus itself.
      if (shownChatRef.current !== shownChat) {
        event.preventDefault()
        return
      }
      if (restoreDisappearingTrigger && !used && !focusedElsewhere) {
        event.preventDefault()
        setReturnAfterClose(true)
        return
      }
      if (!used || !focusComposer || focusedElsewhere) {
        return
      }
      event.preventDefault()
      focusComposer()
    }
  }
}
