export const JOINED_CARD_PORTAL_ATTR = 'data-native-chat-joined-card-portal'

export const PROMPT_SURFACE_SELECTOR =
  '[data-native-chat-question-card], [data-native-chat-approval-card], [data-native-chat-prompt-strip]'

const FOCUSABLE_SELECTOR =
  'textarea:not([disabled]), input:not([disabled]), button:not([disabled]):not([aria-disabled="true"]), [tabindex]:not([tabindex="-1"])'

export function isFocusLost(): boolean {
  return document.activeElement === null || document.activeElement === document.body
}

export function isElementInPortalForInstance(element: Element, instanceId: string): boolean {
  const portal = element.closest(`[${JOINED_CARD_PORTAL_ATTR}]`)
  return portal !== null && portal.getAttribute(JOINED_CARD_PORTAL_ATTR) === instanceId
}

export function isElementFocusable(element: HTMLElement): boolean {
  if (
    !element.isConnected ||
    element.hasAttribute('disabled') ||
    element.getAttribute('aria-disabled') === 'true' ||
    element.closest('[inert]') !== null
  ) {
    return false
  }
  return typeof element.checkVisibility === 'function'
    ? element.checkVisibility({ visibilityProperty: true })
    : true
}

export function tryFocus(element: HTMLElement | null): boolean {
  if (!element || !isElementFocusable(element)) {
    return false
  }
  element.focus()
  return document.activeElement === element
}

export function firstFocusableIn(
  container: Element | null,
  isExcluded?: (candidate: HTMLElement) => boolean
): HTMLElement | null {
  if (!container) {
    return null
  }
  for (const candidate of container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)) {
    if (!isExcluded?.(candidate) && isElementFocusable(candidate)) {
      return candidate
    }
  }
  return null
}

/** Focuses the highest-priority mounted, visible, enabled target in this pane (composer -> prompt -> dock -> root). */
export function focusBestJoinedCardFallback(input: {
  root: HTMLDivElement | null
  composerShown: boolean
  answerablePrompt: boolean
  questionAnswerInput: HTMLTextAreaElement | null
  focusComposer: () => void
  isElementInsideThisCard: (element: Element | null) => boolean
}): boolean {
  const {
    root,
    composerShown,
    answerablePrompt,
    questionAnswerInput,
    focusComposer,
    isElementInsideThisCard
  } = input
  if (!root) {
    return false
  }
  const isExcluded = (candidate: HTMLElement): boolean =>
    isElementInsideThisCard(candidate) ||
    candidate.closest('[data-native-chat-joined-card]') !== null
  if (composerShown) {
    const editor = root.querySelector<HTMLElement>('[data-native-chat-prompt-editor="true"]')
    if (tryFocus(editor)) {
      return true
    }
    focusComposer()
    if (
      document.activeElement instanceof HTMLElement &&
      root.contains(document.activeElement) &&
      !isExcluded(document.activeElement)
    ) {
      return true
    }
  }
  if (answerablePrompt) {
    if (tryFocus(questionAnswerInput)) {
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
  if (dock && dock.tabIndex >= 0 && tryFocus(dock)) {
    return true
  }
  if (root.tabIndex < 0 && !root.hasAttribute('tabindex')) {
    root.tabIndex = -1
  }
  return tryFocus(root)
}
