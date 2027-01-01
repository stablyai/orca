import type { ViewStyle } from 'react-native'

/** Page only (mobile-native-chat-underlay.web.tsx): elsewhere the transcript ends above the composer. */
export function useMobileNativeChatUnderlay(): {
  wrapRef: (node: unknown) => void
  holderRef: (node: unknown) => void
  holderStyle: ViewStyle | null
} {
  return { wrapRef: noRef, holderRef: noRef, holderStyle: null }
}

function noRef(): void {}
