export const NATIVE_CHAT_ROW_CHROME_REVEAL =
  'transition-opacity can-hover:pointer-events-none can-hover:opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 [.group:has(:focus-visible)_&]:pointer-events-auto [.group:has(:focus-visible)_&]:opacity-100'
export const NATIVE_CHAT_TIMESTAMP_REVEAL =
  'transition-opacity can-hover:opacity-0 group-hover:opacity-100 [.group:has(:focus-visible)_&]:opacity-100'

/** Bot chats keep the message time visible and reveal only the interactive controls on hover/focus. */
export function nativeChatRowChromeReveal(
  botChat: boolean,
  reveal: boolean
): { containerClassName?: string; actionsClassName?: string; timestampClassName?: string } {
  if (reveal) {
    return botChat
      ? { actionsClassName: NATIVE_CHAT_ROW_CHROME_REVEAL }
      : { containerClassName: NATIVE_CHAT_ROW_CHROME_REVEAL }
  }
  return botChat ? {} : { timestampClassName: NATIVE_CHAT_TIMESTAMP_REVEAL }
}
