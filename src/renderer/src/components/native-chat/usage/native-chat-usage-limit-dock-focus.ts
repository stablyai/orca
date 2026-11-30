import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type RefObject
} from 'react'
import type { NativeChatDockJoinTarget } from '../pane/dock/native-chat-dock-joined-card'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'

type StructuredTarget = Parameters<typeof executionHostIdForStructuredTarget>[0]

const PROMPT_SURFACE_SELECTOR =
  '[data-native-chat-question-card], [data-native-chat-approval-card], [data-native-chat-prompt-strip]'
const FOCUSABLE_SELECTOR =
  'textarea:not([disabled]), input:not([disabled]), button:not([disabled]):not([aria-disabled="true"]), [tabindex]:not([tabindex="-1"])'

function isFocusLost(): boolean {
  return document.activeElement === null || document.activeElement === document.body
}

function isElementInPortalForInstance(element: Element, instanceId: string): boolean {
  const portal = element.closest('[data-usage-limit-portal]')
  return portal !== null && portal.getAttribute('data-usage-limit-portal') === instanceId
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

function firstFocusableIn(
  container: Element | null,
  isExcluded?: (candidate: HTMLElement) => boolean
): HTMLElement | null {
  if (!container) {
    return null
  }
  for (const candidate of container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)) {
    if (isExcluded?.(candidate)) {
      continue
    }
    if (isElementFocusable(candidate)) {
      return candidate
    }
  }
  return null
}

export type UsageLimitDockFocusController = {
  /** Unique id stamping this pane's card and its portalled menus so panes never steal each other's focus. */
  instanceId: string
  /** Attaches the leaving/active card root element for instance-scoped DOM containment checks. */
  bindCardElement: (element: HTMLDivElement | null) => void
  /** Called from bubbling React `onFocus` on the joined card wrapper (covers portalled menus/dialogs). */
  markCardFocused: (target?: EventTarget | null) => void
  /** Synchronously checks whether this instance's card or its portal still holds focus. */
  cardHoldsFocus: () => boolean
  /** Transfers focus to the highest-priority mounted, visible, enabled target in this pane if THIS
   *  departing card owned focus. Returns true if focus is safely outside this card. */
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
  const instanceId = useId()
  const cardElementRef = useRef<HTMLDivElement | null>(null)
  const ownedRef = useRef(false)
  const ownedElementRef = useRef<Element | null>(null)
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

  const isElementInsideThisCard = useCallback(
    (element: Element | null): boolean => {
      if (element === null) {
        return false
      }
      if (cardElementRef.current?.contains(element) === true) {
        return true
      }
      if (isElementInPortalForInstance(element, instanceId)) {
        return true
      }
      // Covers third-party React portals mounted inside this card (e.g. account switcher menus)
      // whose synthetic React `onFocus` bubbled to this card wrapper.
      return ownedRef.current && ownedElementRef.current === element
    },
    [instanceId]
  )

  const bindCardElement = useCallback((element: HTMLDivElement | null) => {
    cardElementRef.current = element
  }, [])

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
      const insideCardOrTaggedPortal =
        target !== null &&
        (cardElementRef.current?.contains(target) === true ||
          isElementInPortalForInstance(target, instanceId))
      if (!insideCardOrTaggedPortal) {
        // If `target` is inside a React portal owned by this card (e.g. account switcher), React's
        // bubbling `onFocus` fires right after capture `focusin` and re-establishes ownership.
        ownedRef.current = false
        ownedElementRef.current = null
      }
    }
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      cancelRaf()
    }
  }, [cancelRaf, instanceId])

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
    const isExcluded = (candidate: HTMLElement): boolean =>
      isElementInsideThisCard(candidate) ||
      candidate.closest('[data-native-chat-joined-card]') !== null
    if (showComposer) {
      const editor = root.querySelector<HTMLElement>('[data-native-chat-prompt-editor="true"]')
      if (tryFocus(editor)) {
        return true
      }
      focusBox()
      if (
        document.activeElement instanceof HTMLElement &&
        root.contains(document.activeElement) &&
        !isExcluded(document.activeElement)
      ) {
        return true
      }
    }
    if (hasPrompt) {
      if (tryFocus(questionAnswerInputRef.current)) {
        return true
      }
      const promptContainer = root.querySelector(PROMPT_SURFACE_SELECTOR)
      if (tryFocus(firstFocusableIn(promptContainer, isExcluded))) {
        return true
      }
    }
    const dock = root.querySelector<HTMLElement>('[data-native-chat-dock]')
    if (tryFocus(firstFocusableIn(dock, isExcluded))) {
      return true
    }
    // Preserve NativeChatDock's tabIndex={0} only-while-scrolls contract: only focus dock when focusable.
    if (dock && dock.tabIndex >= 0 && tryFocus(dock)) {
      return true
    }
    return tryFocus(root)
  }, [rootRef, questionAnswerInputRef, isElementInsideThisCard])

  const markCardFocused = useCallback((target?: EventTarget | null) => {
    ownedRef.current = true
    ownedElementRef.current = target instanceof Element ? target : null
  }, [])

  const cardHoldsFocus = useCallback((): boolean => {
    return isElementInsideThisCard(document.activeElement)
  }, [isElementInsideThisCard])

  const recoverFocus = useCallback((): boolean => {
    const insideThisCard = isElementInsideThisCard(document.activeElement)
    const hadOwnership = ownedRef.current || insideThisCard
    ownedRef.current = false
    ownedElementRef.current = null
    cancelRaf()
    if (!hadOwnership || !latestRef.current.isVisible || !document.hasFocus()) {
      return !insideThisCard
    }
    // Only transfer if focus is still in THIS departing card/portal or already dropped to body/null.
    if (!isFocusLost() && !insideThisCard) {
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
        (isFocusLost() || isElementInsideThisCard(document.activeElement))
      ) {
        focusBestTarget()
      }
    })
    return !isElementInsideThisCard(document.activeElement)
  }, [cancelRaf, focusBestTarget, isElementInsideThisCard])

  return useMemo(
    () => ({
      instanceId,
      bindCardElement,
      markCardFocused,
      cardHoldsFocus,
      recoverFocus,
      disarm
    }),
    [instanceId, bindCardElement, markCardFocused, cardHoldsFocus, recoverFocus, disarm]
  )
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
