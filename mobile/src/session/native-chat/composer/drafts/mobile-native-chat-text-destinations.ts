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
// Where the running (or last) dictation was captured to land, for surfaces that hold still while it runs.
let capturedScope: string | null = null
const capturedScopeListeners = new Set<() => void>()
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
  focusedScope = scope
}
// A closed field gives up the dictation target, so the next one falls back to the chat on screen.
export function blurMobileNativeChatTextDestination(scope: string): void {
  if (focusedScope === scope) {
    focusedScope = null
  }
}
export function captureMobileNativeChatTextDestination():
  | MobileNativeChatTextDestination
  | undefined {
  const destination = focusedScope ? textDestinations.get(focusedScope)?.() : undefined
  if (capturedScope !== (destination?.scope ?? null)) {
    capturedScope = destination?.scope ?? null
    capturedScopeListeners.forEach((listener) => listener())
  }
  return destination
}
/** Whether the dictation last started was captured by a field whose scope passes `matches`. */
export function useMobileNativeChatDictationCaptured(matches: (scope: string) => boolean): boolean {
  const read = (): boolean => capturedScope !== null && matches(capturedScope)
  return useSyncExternalStore(
    (listener) => {
      capturedScopeListeners.add(listener)
      return () => {
        capturedScopeListeners.delete(listener)
      }
    },
    read,
    read
  )
}
