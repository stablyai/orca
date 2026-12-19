export const NATIVE_CHAT_TEXT_SIZE_MIN = 11
export const NATIVE_CHAT_TEXT_SIZE_MAX = 28

export function boundNativeChatTextSize(size: number): number {
  return Math.min(NATIVE_CHAT_TEXT_SIZE_MAX, Math.max(NATIVE_CHAT_TEXT_SIZE_MIN, size))
}
