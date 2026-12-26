export const NATIVE_CHAT_ROW_CHROME_REVEAL =
  'transition-opacity can-hover:pointer-events-none can-hover:opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 [.group:has(:focus-visible)_&]:pointer-events-auto [.group:has(:focus-visible)_&]:opacity-100'

/** Bot chats keep the message time visible and reveal only the interactive controls on hover/focus. */
export function nativeChatRowChromeReveal(
  botChat: boolean,
  reveal: boolean
): { containerClassName?: string; actionsClassName?: string } {
  if (!reveal) {
    return {}
  }
  return botChat
    ? { actionsClassName: NATIVE_CHAT_ROW_CHROME_REVEAL }
    : { containerClassName: NATIVE_CHAT_ROW_CHROME_REVEAL }
}
