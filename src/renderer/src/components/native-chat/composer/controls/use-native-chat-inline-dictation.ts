import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  claimInlineDictationHost,
  useInlineDictationSession,
  type DictationInlineSession
} from '../../../dictation/dictation-inline-store'

function isComposerElementVisible(element: HTMLElement | null): boolean {
  if (!element || !element.isConnected || element.closest('[hidden], [inert]') !== null) {
    return false
  }
  return typeof element.checkVisibility === 'function'
    ? element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    : true
}

export function useNativeChatInlineDictation(
  docked: boolean,
  inputOwnedByCard: boolean,
  draftScopeKey: string,
  cardRef: RefObject<HTMLDivElement | null>,
  textareaRef: RefObject<{ focus: () => void } | null>
): DictationInlineSession | null {
  const inlineSession = useInlineDictationSession(docked ? draftScopeKey : null)
  const [visible, setVisible] = useState(true)
  const canHost = docked && !inputOwnedByCard && visible
  const active = canHost && inlineSession !== null
  const wasActiveRef = useRef(false)
  const ownedFocusRef = useRef(false)

  // Release the inline host whenever a replacement card or hidden ancestor hides this composer.
  useLayoutEffect(() => {
    if (!docked || inputOwnedByCard) {
      return
    }
    const card = cardRef.current
    if (!card) {
      return
    }
    const syncVisibility = (): void => {
      const next = isComposerElementVisible(card)
      setVisible((prev) => (prev === next ? prev : next))
    }
    syncVisibility()
    const resize = new ResizeObserver(syncVisibility)
    resize.observe(card)
    const mutations = new MutationObserver(syncVisibility)
    for (let node: HTMLElement | null = card; node; node = node.parentElement) {
      mutations.observe(node, { attributes: true, attributeFilter: ['hidden', 'inert', 'style'] })
    }
    return () => {
      resize.disconnect()
      mutations.disconnect()
    }
  }, [docked, inputOwnedByCard, cardRef])

  useLayoutEffect(
    () => (canHost ? claimInlineDictationHost(draftScopeKey) : undefined),
    [canHost, draftScopeKey]
  )

  useLayoutEffect(() => {
    const card = cardRef.current
    const doc = card?.ownerDocument
    if (!wasActiveRef.current && active) {
      const activeEl = doc?.activeElement ?? null
      const chatRoot = card?.closest('[data-native-chat-root]') ?? null
      ownedFocusRef.current =
        activeEl === null ||
        activeEl === doc?.body ||
        activeEl === doc?.documentElement ||
        (card !== null && card.contains(activeEl)) ||
        (chatRoot !== null && chatRoot.contains(activeEl))
    } else if (wasActiveRef.current && !active && ownedFocusRef.current) {
      const activeEl = doc?.activeElement ?? null
      const chatRoot = card?.closest('[data-native-chat-root]') ?? null
      const stillInOwnChat =
        activeEl === null ||
        activeEl === doc?.body ||
        activeEl === doc?.documentElement ||
        (card !== null && card.contains(activeEl)) ||
        activeEl === chatRoot
      if (stillInOwnChat && canHost) {
        textareaRef.current?.focus()
      }
      ownedFocusRef.current = false
    }
    wasActiveRef.current = active
  }, [active, canHost, cardRef, textareaRef])

  return active ? inlineSession : null
}
