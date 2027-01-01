import { spacing } from '../../../theme/mobile-theme'

export function externalAllowance(root: HTMLElement | null): number {
  if (!root || !visible(root)) {
    return 0
  }
  const rect = root.getBoundingClientRect()
  const style = getComputedStyle(root)
  // Where it rests: it may be riding the keyboard.
  const ridden = new DOMMatrixReadOnly(style.transform).m42
  const viewport = window.visualViewport
  let top = Math.max(
    rect.top -
      ridden +
      (Number.parseFloat(style.borderTopWidth) || 0) +
      (Number.parseFloat(style.paddingTop) || 0),
    viewport?.offsetTop ?? 0
  )
  let bottom = Math.min(
    rect.bottom -
      ridden -
      (Number.parseFloat(style.borderBottomWidth) || 0) -
      (Number.parseFloat(style.paddingBottom) || 0),
    window.innerHeight,
    viewport ? viewport.offsetTop + viewport.height : window.innerHeight
  )
  for (let parent = root.parentElement; parent; parent = parent.parentElement) {
    const computed = getComputedStyle(parent)
    if (/(auto|scroll|hidden|clip)/.test(computed.overflowY || computed.overflow)) {
      const bounds = parent.getBoundingClientRect()
      top = Math.max(top, bounds.top)
      bottom = Math.min(bottom, bounds.bottom)
    }
  }
  return Math.max(0, bottom - top)
}

/** Keeps the state card in sight while the rest of the dock scrolls under it. Returns the room it takes. */
export function pinStateCard(viewport: HTMLElement, allowance: number): number {
  const card = stateCardOf(viewport)
  if (!card) {
    return 0
  }
  const { height } = card.getBoundingClientRect()
  // A card that would leave too little room for the message box scrolls away with the rest.
  const pinned = height > 0 && height <= allowance / 2
  Object.assign(card.style, {
    position: pinned ? 'sticky' : 'relative',
    top: pinned ? `${-spacing.xs}px` : '',
    zIndex: pinned ? '1' : ''
  })
  return pinned ? height : 0
}

const stateCardOf = (viewport: HTMLElement) =>
  viewport.querySelector<HTMLElement>('[data-testid="native-chat-state"]')

/** Where the viewport shows what scrolls: below a pinned state card. */
export function openBounds(viewport: HTMLElement): {
  top: number
  bottom: number
  height: number
} {
  const { top, bottom } = viewport.getBoundingClientRect()
  const card = stateCardOf(viewport)
  const covered = card?.style.position === 'sticky' ? card.getBoundingClientRect().height : 0
  return { top: top + covered, bottom, height: viewport.clientHeight - covered }
}

export function visible(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect()
  return element.isConnected && rect.width > 0 && rect.height > 0
}

export function composerGroupOf(target: HTMLElement): HTMLElement {
  return (
    target.closest<HTMLElement>('[data-testid="queued-card-editor"]') ??
    target.closest<HTMLElement>('[data-testid="native-chat-composer-group"]') ??
    target
  )
}

export function fittingComposerSurface(target: HTMLElement, viewport: HTMLElement): HTMLElement {
  for (const surface of [
    composerGroupOf(target),
    target.closest<HTMLElement>('[data-testid="native-chat-composer-inset"]'),
    target.closest<HTMLElement>('[data-testid="native-chat-composer"]')
  ]) {
    if (
      surface &&
      visible(surface) &&
      surface.getBoundingClientRect().height <= openBounds(viewport).height
    ) {
      return surface
    }
  }
  return target
}

function revealOffset(viewport: HTMLElement, target: HTMLElement, bottom: boolean): number {
  const bounds = openBounds(viewport)
  const rect = target.getBoundingClientRect()
  if (rect.height > bounds.height || (rect.top >= bounds.top && rect.bottom <= bounds.bottom)) {
    return 0
  }
  if (bottom || rect.bottom > bounds.bottom) {
    return rect.bottom - bounds.bottom
  }
  return rect.top - bounds.top
}

export function surfaceVisibility(viewport: HTMLElement, target: HTMLElement) {
  const rect = target.getBoundingClientRect()
  const bounds = openBounds(viewport)
  return {
    visible: rect.bottom > bounds.top && rect.top < bounds.bottom,
    clipped: Math.max(0, bounds.top - rect.top) + Math.max(0, rect.bottom - bounds.bottom)
  }
}

export function focusedLowerElement(content: HTMLElement): HTMLElement | null {
  const target = content.ownerDocument.activeElement
  return target instanceof HTMLElement && content.contains(target) && visible(target)
    ? target
    : null
}

export function revealComposerSurface(
  viewport: HTMLElement,
  target: HTMLElement,
  requested: HTMLElement | null,
  menu: boolean,
  write: (node: HTMLElement, offset: number) => void
) {
  for (
    let parent = target.parentElement;
    parent && parent !== viewport;
    parent = parent.parentElement
  ) {
    const style = getComputedStyle(parent)
    if (/(auto|scroll)/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight) {
      write(
        parent,
        parent.scrollTop + revealOffset(parent, fittingComposerSurface(target, parent), false)
      )
    }
  }
  const group =
    target.closest<HTMLElement>('[data-testid="queued-card-editor"]') ??
    (requested && requested.contains(target) && visible(requested)
      ? requested
      : composerGroupOf(target))
  const surface =
    group.getBoundingClientRect().height <= openBounds(viewport).height
      ? group
      : fittingComposerSurface(target, viewport)
  write(viewport, viewport.scrollTop + revealOffset(viewport, surface, menu && surface !== group))
}
