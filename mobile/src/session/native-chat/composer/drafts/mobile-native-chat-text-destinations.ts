import { useSyncExternalStore } from 'react'
import type { MobileDictationAnchor } from '../../../../dictation/mobile-dictation-text-insertion'

// Read when dictation starts: where its text will land and how to put it there.
export type MobileNativeChatTextDestination = {
  scope: string | null
  anchor: MobileDictationAnchor | null
  insert: (text: string) => boolean | void
}
export const MOBILE_NATIVE_CHAT_ASK_SCOPE_PREFIX = 'native-chat-ask:'
/** Dictation aimed at a question card's typed answer, so the card stays up instead of folding for the composer. */
export const isMobileNativeChatAskScope = (scope: string): boolean =>
  scope.startsWith(MOBILE_NATIVE_CHAT_ASK_SCOPE_PREFIX)
const textDestinations = new Map<string, () => MobileNativeChatTextDestination>()
let focusedScope: string | null = null
const focusedScopeListeners = new Set<() => void>()
function setFocusedScope(scope: string | null): void {
  if (focusedScope !== scope) {
    focusedScope = scope
    focusedScopeListeners.forEach((listener) => listener())
  }
}
export function registerMobileNativeChatTextDestination(
  scope: string,
  capture: () => MobileNativeChatTextDestination
): () => void {
  textDestinations.set(scope, capture)
  return () => {
    if (textDestinations.get(scope) === capture) {
      textDestinations.delete(scope)
    }
  }
}
export function focusMobileNativeChatTextDestination(scope: string): void {
  setFocusedScope(scope)
}
// A closed field gives up the dictation target, so the next one falls back to the chat on screen.
export function blurMobileNativeChatTextDestination(scope: string): void {
  if (focusedScope === scope) {
    setFocusedScope(null)
  }
}
export function captureMobileNativeChatTextDestination():
  | MobileNativeChatTextDestination
  | undefined {
  return focusedScope ? textDestinations.get(focusedScope)?.() : undefined
}
/** Whether dictation started now would land in a field whose scope passes `matches`. */
export function useMobileNativeChatTextDestinationFocused(
  matches: (scope: string) => boolean
): boolean {
  const read = (): boolean => focusedScope !== null && matches(focusedScope)
  return useSyncExternalStore(
    (listener) => {
      focusedScopeListeners.add(listener)
      return () => {
        focusedScopeListeners.delete(listener)
      }
    },
    read,
    read
  )
}
