import { useCallback, useLayoutEffect, useRef, type RefCallback } from 'react'

const SETTINGS_TARGET_HIGHLIGHT_CLASS_NAME = 'settings-target-highlight'

const SETTINGS_TITLE_TARGET_PREFIX = 'settings-title:'

// Search entries without an anchor id target their rendered row by title.
export function getSettingsTitleTargetId(title: string): string {
  return `${SETTINGS_TITLE_TARGET_PREFIX}${title}`
}

export function parseSettingsTitleTargetId(targetId: string): string | null {
  return targetId.startsWith(SETTINGS_TITLE_TARGET_PREFIX)
    ? targetId.slice(SETTINGS_TITLE_TARGET_PREFIX.length)
    : null
}

const SETTINGS_GROUP_CARD_SELECTOR = '[data-settings-group-card]'
const SETTINGS_PAGE_CARD_ATTRIBUTE = 'data-settings-card'
const SETTINGS_TARGET_LOOSE_ATTRIBUTE = 'data-settings-target-loose'

function isBorderedSettingsCard(element: HTMLElement): boolean {
  const style = getComputedStyle(element)
  return (
    Number.parseFloat(style.borderLeftWidth) > 0 &&
    Number.parseFloat(style.borderTopLeftRadius) >= 8
  )
}

// Rows sit at different insets (nested rows, sub-fields), so measure the gap from the row to
// its card's inner edges instead of assuming one gutter. The page panel around Settings is never a setting's card.
function findEnclosingSettingsCard(element: HTMLElement): HTMLElement | null {
  const groupCard = element.parentElement?.closest<HTMLElement>(SETTINGS_GROUP_CARD_SELECTOR)
  if (groupCard) {
    return groupCard
  }
  for (
    let node = element.parentElement;
    node && !node.hasAttribute(SETTINGS_PAGE_CARD_ATTRIBUTE);
    node = node.parentElement
  ) {
    if (isBorderedSettingsCard(node)) {
      return node
    }
  }
  return null
}

// An anchor on a whole section (title plus card) tints only its card, so the tint keeps the card's corners;
// one on several rows (`data-settings-target-rows`) tints each, as a single row's.
export function resolveSettingsHighlightElements(target: HTMLElement): HTMLElement[] {
  if (target.hasAttribute('data-settings-target-rows')) {
    return [...target.querySelectorAll<HTMLElement>('[data-settings-row]')]
  }
  if (target.matches(SETTINGS_GROUP_CARD_SELECTOR) || findEnclosingSettingsCard(target)) {
    return [target]
  }
  return [target.querySelector<HTMLElement>(SETTINGS_GROUP_CARD_SELECTOR) ?? target]
}

export function applySettingsTargetHighlightBleed(target: HTMLElement): void {
  const card = findEnclosingSettingsCard(target)
  if (!card) {
    // No card edges to bleed to, so CSS grows a halo; a highlighted card keeps its own edges.
    if (!target.matches(SETTINGS_GROUP_CARD_SELECTOR) && !isBorderedSettingsCard(target)) {
      target.setAttribute(SETTINGS_TARGET_LOOSE_ATTRIBUTE, '')
    }
    return
  }
  const cardRect = card.getBoundingClientRect()
  const cardStyle = getComputedStyle(card)
  const targetRect = target.getBoundingClientRect()
  const left = targetRect.left - cardRect.left - Number.parseFloat(cardStyle.borderLeftWidth)
  const right = cardRect.right - Number.parseFloat(cardStyle.borderRightWidth) - targetRect.right
  target.style.setProperty('--settings-target-bleed-left', `${Math.max(0, left)}px`)
  target.style.setProperty('--settings-target-bleed-right', `${Math.max(0, right)}px`)
}

export function highlightSettingsTarget(target: HTMLElement): void {
  target.classList.add(SETTINGS_TARGET_HIGHLIGHT_CLASS_NAME)
  applySettingsTargetHighlightBleed(target)
}

export function clearSettingsTargetHighlight(target: HTMLElement): void {
  target.classList.remove(SETTINGS_TARGET_HIGHLIGHT_CLASS_NAME)
  target.style.removeProperty('--settings-target-bleed-left')
  target.style.removeProperty('--settings-target-bleed-right')
  target.removeAttribute(SETTINGS_TARGET_LOOSE_ATTRIBUTE)
}

const SETTINGS_TARGET_REVEAL_EVENT = 'orca-settings-target-reveal'

// Collapsed sections keep their rows mounted but hidden; the jump asks each one around the target to open.
export function requestSettingsTargetReveal(target: HTMLElement): void {
  target.dispatchEvent(new Event(SETTINGS_TARGET_REVEAL_EVENT, { bubbles: true }))
}

// A ref callback, so a disclosure that mounts later (or remounts) still gets the listener.
export function useSettingsTargetReveal<T extends HTMLElement>(
  onReveal: () => void
): RefCallback<T> {
  const onRevealRef = useRef(onReveal)
  useLayoutEffect(() => {
    onRevealRef.current = onReveal
  })
  return useCallback((node: T | null) => {
    if (!node) {
      return
    }
    const listener = (): void => onRevealRef.current()
    node.addEventListener(SETTINGS_TARGET_REVEAL_EVENT, listener)
    return () => node.removeEventListener(SETTINGS_TARGET_REVEAL_EVENT, listener)
  }, [])
}
