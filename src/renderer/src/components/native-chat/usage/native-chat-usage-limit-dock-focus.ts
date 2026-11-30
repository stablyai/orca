import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type RefObject
} from 'react'
import {
  focusBestJoinedCardFallback,
  isElementInPortalForInstance,
  isFocusLost,
  JOINED_CARD_PORTAL_ATTR,
  tryFocus
} from './native-chat-joined-card-focus-dom'

export { JOINED_CARD_PORTAL_ATTR }

export type JoinedCardFocusSnapshot = {
  hadOwnership: boolean
  epoch: number
}

export type UsageLimitDockFocusController = {
  instanceId: string
  bindCardElement: (element: HTMLDivElement | null) => void
  markCardFocused: (target?: EventTarget | null) => void
  markInlineSurfaceFocused: (surfaceKey: string, target?: EventTarget | null) => void
  cardHoldsFocus: () => boolean
  captureFocusSnapshot: () => JoinedCardFocusSnapshot
  transferFocusAfterSwap: (
    captured: JoinedCardFocusSnapshot,
    preferredTarget?: HTMLElement | null
  ) => boolean
  completeLeaveRecovery: (captured: JoinedCardFocusSnapshot) => boolean
  recoverFocus: () => boolean
  releaseForExternalHandoff: () => void
  disarm: () => void
}

/** Parent-owned focus tracker and recovery for the dock's joined card (sign-in & usage-limit). */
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
  const inlineOwnedRef = useRef<{ surfaceKey: string; element: Element | null } | null>(null)
  const armedRef = useRef(false)
  const focusEpochRef = useRef(0)
  const rafRef = useRef<number | null>(null)
  const latestRef = useRef({ isVisible, composerShown, answerablePrompt, focusComposer })
  useLayoutEffect(() => {
    latestRef.current = { isVisible, composerShown, answerablePrompt, focusComposer }
  }, [isVisible, composerShown, answerablePrompt, focusComposer])

  const isElementInsideThisCard = useCallback(
    (element: Element | null): boolean => {
      if (element === null) {
        return false
      }
      if (
        cardElementRef.current?.contains(element) === true ||
        isElementInPortalForInstance(element, instanceId)
      ) {
        return true
      }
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

  const releaseForExternalHandoff = useCallback(() => {
    disarm()
    ownedRef.current = false
    ownedElementRef.current = null
    inlineOwnedRef.current = null
  }, [disarm])

  useEffect(() => {
    const onFocusIn = (event: FocusEvent): void => {
      focusEpochRef.current += 1
      const target = event.target instanceof Element ? event.target : null
      const insideCardOrTaggedPortal =
        target !== null &&
        (cardElementRef.current?.contains(target) === true ||
          isElementInPortalForInstance(target, instanceId))
      // Synchronously record pre-removal ownership for BOTH the card and its portalled menus (N3)
      // so synchronous swaps always observe accurate ownership even after React detaches the outgoing DOM.
      if (insideCardOrTaggedPortal) {
        ownedRef.current = true
        ownedElementRef.current = target
      } else {
        ownedRef.current = false
        ownedElementRef.current = null
      }
      if (inlineOwnedRef.current && inlineOwnedRef.current.element !== target) {
        inlineOwnedRef.current = null
      }
    }
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      cancelRaf()
    }
  }, [cancelRaf, instanceId])

  useEffect(() => {
    if (!isVisible) {
      disarm()
    }
  }, [isVisible, scopeKey, disarm])

  const focusBestTarget = useCallback(
    (): boolean =>
      focusBestJoinedCardFallback({
        root: rootRef.current,
        composerShown: latestRef.current.composerShown,
        answerablePrompt: latestRef.current.answerablePrompt,
        questionAnswerInput: questionAnswerInputRef.current,
        focusComposer: latestRef.current.focusComposer,
        isElementInsideThisCard
      }),
    [rootRef, questionAnswerInputRef, isElementInsideThisCard]
  )

  const markCardFocused = useCallback((target?: EventTarget | null) => {
    ownedRef.current = true
    ownedElementRef.current = target instanceof Element ? target : null
  }, [])

  const markInlineSurfaceFocused = useCallback(
    (surfaceKey: string, target?: EventTarget | null) => {
      inlineOwnedRef.current = { surfaceKey, element: target instanceof Element ? target : null }
    },
    []
  )

  const cardHoldsFocus = useCallback((): boolean => {
    return isElementInsideThisCard(document.activeElement)
  }, [isElementInsideThisCard])

  const captureFocusSnapshot = useCallback((): JoinedCardFocusSnapshot => {
    const active = document.activeElement
    const insideCard = isElementInsideThisCard(active)
    const insideInline =
      inlineOwnedRef.current !== null &&
      (inlineOwnedRef.current.element === active || isFocusLost())
    return {
      hadOwnership: ownedRef.current || insideCard || insideInline,
      epoch: focusEpochRef.current
    }
  }, [isElementInsideThisCard])

  const transferFocusAfterSwap = useCallback(
    (captured: JoinedCardFocusSnapshot, preferredTarget?: HTMLElement | null): boolean => {
      cancelRaf()
      if (
        !captured.hadOwnership ||
        !latestRef.current.isVisible ||
        !document.hasFocus() ||
        focusEpochRef.current !== captured.epoch
      ) {
        return !isElementInsideThisCard(document.activeElement)
      }
      if (preferredTarget && tryFocus(preferredTarget)) {
        return true
      }
      focusBestTarget()
      return !isElementInsideThisCard(document.activeElement)
    },
    [cancelRaf, focusBestTarget, isElementInsideThisCard]
  )

  const completeLeaveRecovery = useCallback(
    (captured: JoinedCardFocusSnapshot): boolean => {
      cancelRaf()
      const active = document.activeElement
      const insideCard = isElementInsideThisCard(active)
      if (!document.hasFocus()) {
        // Blurred window (F2a): never steal OS/window focus, but drop any card-local activeElement
        // so the 200ms leave fallback always finishes leaving -> idle cleanly.
        if (insideCard && active instanceof HTMLElement) {
          active.blur()
        }
        return true
      }
      if (
        captured.hadOwnership &&
        latestRef.current.isVisible &&
        focusEpochRef.current === captured.epoch &&
        (isFocusLost() || insideCard)
      ) {
        focusBestTarget()
      } else if (insideCard) {
        focusBestTarget()
      }
      if (
        isElementInsideThisCard(document.activeElement) &&
        document.activeElement instanceof HTMLElement
      ) {
        document.activeElement.blur()
      }
      return true
    },
    [cancelRaf, focusBestTarget, isElementInsideThisCard]
  )

  const recoverFocus = useCallback((): boolean => {
    const insideThisCard = isElementInsideThisCard(document.activeElement)
    const hadOwnership = ownedRef.current || insideThisCard
    ownedRef.current = false
    ownedElementRef.current = null
    cancelRaf()
    if (!hadOwnership || !latestRef.current.isVisible || !document.hasFocus()) {
      return !insideThisCard
    }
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
      markInlineSurfaceFocused,
      cardHoldsFocus,
      captureFocusSnapshot,
      transferFocusAfterSwap,
      completeLeaveRecovery,
      recoverFocus,
      releaseForExternalHandoff,
      disarm
    }),
    [
      instanceId,
      bindCardElement,
      markCardFocused,
      markInlineSurfaceFocused,
      cardHoldsFocus,
      captureFocusSnapshot,
      transferFocusAfterSwap,
      completeLeaveRecovery,
      recoverFocus,
      releaseForExternalHandoff,
      disarm
    ]
  )
}
