import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { NativeChatDockJoinTarget } from '../pane/dock/native-chat-dock-joined-card'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'

type StructuredTarget = Parameters<typeof executionHostIdForStructuredTarget>[0]

const CARD_OR_PORTAL_SELECTOR = '[data-native-chat-joined-card], [data-usage-limit-portal]'
const PROMPT_SURFACE_SELECTOR =
  '[data-native-chat-question-card], [data-native-chat-approval-card], [data-native-chat-prompt-strip]'
const FOCUSABLE_SELECTOR =
  'textarea:not([disabled]), input:not([disabled]), button:not([disabled]):not([aria-disabled="true"]), [tabindex]:not([tabindex="-1"])'

function isFocusLost(): boolean {
  return document.activeElement === null || document.activeElement === document.body
}

function isElementInsideLeavingCard(element: Element | null): boolean {
  return element !== null && element.closest(CARD_OR_PORTAL_SELECTOR) !== null
}

function isElementFocusable(element: HTMLElement): boolean {
  if (
    !element.isConnected ||
    element.hasAttribute('disabled') ||
    element.getAttribute('aria-disabled') === 'true' ||
    element.closest('[inert]') !== null
  ) {
    return false
  }
  if (typeof element.checkVisibility === 'function') {
    return element.checkVisibility({ visibilityProperty: true })
  }
  return true
}

function tryFocus(element: HTMLElement | null): boolean {
  if (!element || !isElementFocusable(element)) {
    return false
  }
  element.focus()
  return document.activeElement === element
}

function firstFocusableIn(container: Element | null, excludeCard = false): HTMLElement | null {
  if (!container) {
    return null
  }
  for (const candidate of container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)) {
    if (excludeCard && candidate.closest(CARD_OR_PORTAL_SELECTOR) !== null) {
      continue
    }
    if (isElementFocusable(candidate)) {
      return candidate
    }
  }
  return null
}

export type UsageLimitDockFocusController = {
  /** Called from bubbling React `onFocus` on the joined card wrapper (covers portalled menus/dialogs). */
  markCardFocused: () => void
  /** Synchronously checks whether the leaving card or its portal still holds focus. */
  cardHoldsFocus: () => boolean
  /** Transfers focus to the highest-priority mounted, visible, enabled target in this pane if the
   *  departing card owned focus. Returns true if focus is safely outside the leaving card. */
  recoverFocus: () => boolean
  /** Disarms pending deferred recovery (e.g. when a new stop arrives or scope/visibility changes). */
  disarm: () => void
}

/** Parent-owned focus tracker and recovery for the dock's joined card. Lives on a surviving ancestor
 *  (`NativeChatStructuredSession`) so reduced-motion unmounts, scope changes, and fatal dock unmounts
 *  never drop keyboard focus to `document.body` and never steal focus from another pane. */
export function useUsageLimitDockFocusRecovery({
  rootRef,
  isVisible,
  scopeKey,
  composerShown,
  answerablePrompt,
  questionAnswerInputRef,
  focusComposer
}: {
  rootRef: RefObject<HTMLDivElement | null>
  isVisible: boolean
  scopeKey: string
  composerShown: boolean
  answerablePrompt: boolean
  questionAnswerInputRef: RefObject<HTMLTextAreaElement | null>
  focusComposer: () => void
}): UsageLimitDockFocusController {
  const ownedRef = useRef(false)
  const armedRef = useRef(false)
  const focusEpochRef = useRef(0)
  const rafRef = useRef<number | null>(null)
  const latestRef = useRef({
    isVisible,
    composerShown,
    answerablePrompt,
    focusComposer
  })
  useLayoutEffect(() => {
    latestRef.current = { isVisible, composerShown, answerablePrompt, focusComposer }
  }, [isVisible, composerShown, answerablePrompt, focusComposer])

  const cancelRaf = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const disarm = useCallback(() => {
    cancelRaf()
    armedRef.current = false
  }, [cancelRaf])

  useEffect(() => {
    const onFocusIn = (event: FocusEvent): void => {
      focusEpochRef.current += 1
      const target = event.target instanceof Element ? event.target : null
      if (!isElementInsideLeavingCard(target)) {
        ownedRef.current = false
      }
    }
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      cancelRaf()
    }
  }, [cancelRaf])

  // Visibility loss or scope change cancels any deferred rAF from a previous chat.
  useEffect(() => {
    if (!isVisible) {
      disarm()
    }
  }, [isVisible, scopeKey, disarm])

  const focusBestTarget = useCallback((): boolean => {
    const root = rootRef.current
    if (!root) {
      return false
    }
    const {
      composerShown: showComposer,
      answerablePrompt: hasPrompt,
      focusComposer: focusBox
    } = latestRef.current
    if (showComposer) {
      const editor = root.querySelector<HTMLElement>('[data-native-chat-prompt-editor="true"]')
      if (tryFocus(editor)) {
        return true
      }
      focusBox()
      if (
        document.activeElement instanceof HTMLElement &&
        root.contains(document.activeElement) &&
        !isElementInsideLeavingCard(document.activeElement)
      ) {
        return true
      }
    }
    if (hasPrompt) {
      if (tryFocus(questionAnswerInputRef.current)) {
        return true
      }
      const promptContainer = root.querySelector(PROMPT_SURFACE_SELECTOR)
      if (tryFocus(firstFocusableIn(promptContainer, true))) {
        return true
      }
    }
    const dock = root.querySelector<HTMLElement>('[data-native-chat-dock]')
    if (tryFocus(firstFocusableIn(dock, true))) {
      return true
    }
    // Preserve NativeChatDock's tabIndex={0} only-while-scrolls contract: only focus dock when focusable.
    if (dock && dock.tabIndex >= 0 && tryFocus(dock)) {
      return true
    }
    return tryFocus(root)
  }, [rootRef, questionAnswerInputRef])

  const markCardFocused = useCallback(() => {
    ownedRef.current = true
  }, [])

  const cardHoldsFocus = useCallback((): boolean => {
    return isElementInsideLeavingCard(document.activeElement)
  }, [])

  const recoverFocus = useCallback((): boolean => {
    const hadOwnership = ownedRef.current || isElementInsideLeavingCard(document.activeElement)
    ownedRef.current = false
    cancelRaf()
    if (!hadOwnership || !latestRef.current.isVisible || !document.hasFocus()) {
      return !isElementInsideLeavingCard(document.activeElement)
    }
    // Only transfer if focus is still in the departing card/portal or already dropped to body/null.
    if (!isFocusLost() && !isElementInsideLeavingCard(document.activeElement)) {
      return true
    }
    armedRef.current = true
    focusBestTarget()
    const capturedEpoch = focusEpochRef.current
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      if (!armedRef.current) {
        return
      }
      armedRef.current = false
      if (
        latestRef.current.isVisible &&
        document.hasFocus() &&
        focusEpochRef.current === capturedEpoch &&
        (isFocusLost() || isElementInsideLeavingCard(document.activeElement))
      ) {
        focusBestTarget()
      }
    })
    return !isElementInsideLeavingCard(document.activeElement)
  }, [cancelRaf, focusBestTarget])

  return { markCardFocused, cardHoldsFocus, recoverFocus, disarm }
}

/** Computes the dock join target, scope key, and parent-owned focus controller for a structured session. */
export function useStructuredUsageLimitDockBinding(
  pane: { target: StructuredTarget; sessionId: string; isVisible: boolean },
  epoch: string | null | undefined,
  composerShown: boolean,
  answerablePrompt: boolean,
  rootRef: RefObject<HTMLDivElement | null>,
  questionAnswerInputRef: RefObject<HTMLTextAreaElement | null>,
  focusComposer: () => void
): {
  joinTo: NativeChatDockJoinTarget
  scopeKey: string
  focusController: UsageLimitDockFocusController
} {
  const joinTo: NativeChatDockJoinTarget = composerShown
    ? 'composer'
    : answerablePrompt
      ? 'prompt'
      : 'standalone'
  const scopeKey = JSON.stringify([
    executionHostIdForStructuredTarget(pane.target),
    pane.sessionId,
    epoch ?? null
  ])
  const focusController = useUsageLimitDockFocusRecovery({
    rootRef,
    isVisible: pane.isVisible,
    scopeKey,
    composerShown,
    answerablePrompt,
    questionAnswerInputRef,
    focusComposer
  })
  return { joinTo, scopeKey, focusController }
}
