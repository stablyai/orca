import { NATIVE_CHAT_ROOT_SELECTOR } from '@/lib/text-input/paste/native-chat-paste-request'
import { focusNativeChatPromptCard } from '@/lib/text-input/focus/use-native-chat-prompt-card-focus'

/** Once a queue action settles, focus left on the queue or dropped with a removed control goes to
 *  the active prompt card, else the composer. */
export function refocusAfterQueueAction(
  action: Promise<unknown>,
  anchor: Element | null,
  focusComposer: (() => void) | undefined
): void {
  // Read before the action, which may unmount the control.
  const root = anchor?.closest(NATIVE_CHAT_ROOT_SELECTOR)
  void action.then(() => {
    const active = document.activeElement
    if (
      (!active || active === document.body || !active.isConnected || anchor?.contains(active)) &&
      (!root || !focusNativeChatPromptCard(root, null))
    ) {
      focusComposer?.()
    }
  })
}
