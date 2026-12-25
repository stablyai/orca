import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../../../src/shared/collections/listener-set'

import type {
  MobileDictationAnchor,
  MobileDictationPreview
} from '../../../../dictation/mobile-dictation-text-insertion'

// Read when dictation starts: where its text will land and how to put it there.
export type MobileNativeChatTextDestination = {
  scope: string | null
  /** The question its draft answers, if any. */
  question?: string | null
  anchor: MobileDictationAnchor | null
  insert: (text: string) => boolean | void
}
// The words heard so far, drawn in grey where the destination will put them.
export type MobileNativeChatDictationPreview = MobileDictationPreview & {
  scope: string | null
  question?: string | null
}
const textDestinations = new Map<string, () => MobileNativeChatTextDestination>()
let focusedScope: string | null = null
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
  return focusedScope ? textDestinations.get(focusedScope)?.() : undefined
}

const focusedComposerScopes = new Set<string>()
const composerFocusListeners = createListenerSet()

export function setMobileComposerFocused(scope: string | null | undefined, focused: boolean): void {
  if (!scope || focusedComposerScopes.has(scope) === focused) {
    return
  }
  if (focused) {
    focusedComposerScopes.add(scope)
  } else {
    focusedComposerScopes.delete(scope)
  }
  composerFocusListeners.notify()
}

export function useMobileComposerFocused(scope: string | null | undefined): boolean {
  const read = (): boolean => (scope ? focusedComposerScopes.has(scope) : false)
  return useSyncExternalStore(composerFocusListeners.subscribe, read, read)
}

/** Tracks live composer focus (separate from dictation's sticky destination) and clears on hide/unmount. */
export function useMobileComposerFocus(scope: string | null | undefined): {
  focused: boolean
  fieldFocusProps: { onFocus: () => void; onBlur: () => void }
} {
  const storeFocused = useMobileComposerFocused(scope)
  const [localFocused, setLocalFocused] = useState(false)
  const focusedRef = useRef(false)
  const lastScopeRef = useRef(scope)
  useEffect(() => {
    if (lastScopeRef.current !== scope) {
      lastScopeRef.current = scope
      if (scope && focusedRef.current) {
        setMobileComposerFocused(scope, true)
      }
    } else if (scope && !storeFocused) {
      // External focus clear (e.g. hiding the composer) must also reset focusedRef.
      focusedRef.current = false
    }
  }, [scope, storeFocused])
  useEffect(
    () => () => {
      if (scope) {
        blurMobileNativeChatTextDestination(scope)
        setMobileComposerFocused(scope, false)
      }
    },
    [scope]
  )
  return {
    focused: scope ? storeFocused : localFocused,
    fieldFocusProps: {
      onFocus: () => {
        focusedRef.current = true
        setLocalFocused(true)
        if (scope) {
          focusMobileNativeChatTextDestination(scope)
          setMobileComposerFocused(scope, true)
        }
      },
      onBlur: () => {
        focusedRef.current = false
        setLocalFocused(false)
        setMobileComposerFocused(scope, false)
      }
    }
  }
}
