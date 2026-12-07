import { onNewLinkPreferenceChoice } from '@/lib/links/preferences/link-preference-operation'

export type LinkDiscoveryTrigger = {
  element: HTMLElement
  scrollAnchor?: HTMLElement | null
  anchorRect: (event: MouseEvent) => DOMRect
  matches: (event: MouseEvent) => boolean
  isLive: () => boolean
  subscribe?: (dismiss: () => void, check: () => void) => () => void
}

export type LinkDiscoveryInteraction = {
  /** Enter or Space on the link (click detail 0), so the chooser opens onto its first row. */
  openedFromKeyboard: boolean
  attach: (content: HTMLElement | null) => void
  select: (event: MouseEvent, row: HTMLElement) => boolean
  claimSelection: () => boolean
  dismiss: (restore?: boolean) => void
  dispose: () => void
  /** Moves focus into the open chooser: its first row from the keyboard, else the dialog. */
  focus: (fromKeyboard: boolean) => void
}

let active: {
  trigger: LinkDiscoveryTrigger
  interaction: LinkDiscoveryInteraction
  isCurrent?: () => boolean
} | null = null
let generation = 0
const ACTIVATION_TOLERANCE = 4

/** A repeat activation of the open chooser's link hands focus back to the chooser, not the link. */
export function refocusActiveDiscovery(event: MouseEvent): boolean {
  // A chooser whose link changed owner since it opened is replaced by a new one, not reused.
  if (
    !active?.trigger.isLive() ||
    !active.trigger.matches(event) ||
    active.isCurrent?.() === false
  ) {
    return false
  }
  active.interaction.focus(event.detail === 0)
  return true
}

export function startLinkDiscoveryInteraction(
  trigger: LinkDiscoveryTrigger,
  opening: MouseEvent,
  close: () => void,
  restoreFocus: () => void,
  onOutside?: (event: PointerEvent) => void,
  isCurrent?: () => boolean
): LinkDiscoveryInteraction {
  active?.interaction.dismiss(false)
  const version = ++generation
  const doc = trigger.element.ownerDocument
  const win = doc.defaultView
  const events = new AbortController()
  const capture = { capture: true, signal: events.signal }
  let content: HTMLElement | null = null
  let pointer: { row: Element; id: number; x: number; y: number; released: boolean } | null = null
  let closing = false
  let selected = false
  let stopObserving: (() => void) | undefined
  let stopTriggerWatch: (() => void) | undefined
  const scrollAnchor = trigger.scrollAnchor
  const initialInvokerRect = scrollAnchor?.getBoundingClientRect()
  const initialTriggerRect = trigger.element.getBoundingClientRect()
  const protectedRegion = trigger.anchorRect(opening)
  const openingPoint = opening.detail === 0 ? null : { x: opening.clientX, y: opening.clientY }

  const hasNeutralFocus = (oldContent: HTMLElement | null): boolean =>
    !doc.activeElement ||
    doc.activeElement === doc.body ||
    doc.activeElement === doc.documentElement ||
    Boolean(oldContent?.contains(doc.activeElement))

  const dispose = (): void => {
    closing = true
    pointer = null
    events.abort()
    stopObserving?.()
    stopTriggerWatch?.()
    observer.disconnect()
    if (active?.interaction === interaction) {
      active = null
    }
  }

  const dismiss = (restore = true): void => {
    if (closing) {
      return
    }
    const oldContent = content
    const shouldRestore = restore && hasNeutralFocus(oldContent)
    dispose()
    close()
    if (shouldRestore) {
      win?.requestAnimationFrame(() => {
        if (generation === version && doc.hasFocus() && hasNeutralFocus(oldContent)) {
          restoreFocus()
        }
      })
    }
  }

  const check = (): void => {
    if (!trigger.isLive()) {
      dismiss()
    }
  }
  const observer = new MutationObserver(check)
  for (const element of [trigger.element, scrollAnchor]) {
    for (let node = element; node?.parentElement; node = node.parentElement) {
      observer.observe(node.parentElement, { childList: true })
    }
  }
  observer.observe(trigger.element, { attributes: true, attributeFilter: ['href'] })

  const protectsPoint = (event: MouseEvent): boolean =>
    (event.clientX >= protectedRegion.left &&
      event.clientX <= protectedRegion.right &&
      event.clientY >= protectedRegion.top &&
      event.clientY <= protectedRegion.bottom) ||
    (openingPoint !== null &&
      Math.abs(openingPoint.x - event.clientX) <= ACTIVATION_TOLERANCE &&
      Math.abs(openingPoint.y - event.clientY) <= ACTIVATION_TOLERANCE)

  const outside = (press: PointerEvent): void => {
    const oldContent = content
    dismiss(false)
    onOutside?.(press)
    const focusEvents = new AbortController()
    const restore = (release: PointerEvent): void => {
      if (release.pointerId !== press.pointerId) {
        return
      }
      focusEvents.abort()
      win?.requestAnimationFrame(() => {
        if (generation === version && doc.hasFocus() && hasNeutralFocus(oldContent)) {
          restoreFocus()
        }
      })
    }
    const options = { signal: focusEvents.signal, capture: true }
    win?.addEventListener('pointerup', restore, options)
    win?.addEventListener('pointercancel', restore, options)
    win?.addEventListener('blur', () => focusEvents.abort(), { signal: focusEvents.signal })
  }

  doc.addEventListener(
    'pointerdown',
    (event) => {
      pointer = null
      if (trigger.matches(event)) {
        return
      }
      if (!content?.contains(event.target instanceof Node ? event.target : null)) {
        outside(event)
        return
      }
      const row = event.target instanceof Element && event.target.closest('[data-link-popover-row]')
      if (row && event.isTrusted && event.button === 0 && !protectsPoint(event)) {
        pointer = { row, id: event.pointerId, x: event.clientX, y: event.clientY, released: false }
      }
    },
    capture
  )
  doc.addEventListener(
    'pointermove',
    (event) => {
      if (
        pointer?.id === event.pointerId &&
        Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > ACTIVATION_TOLERANCE
      ) {
        pointer = null
      }
    },
    capture
  )
  doc.addEventListener(
    'pointerup',
    (event) => {
      if (pointer) {
        pointer.released =
          pointer.id === event.pointerId &&
          pointer.row.contains(event.target instanceof Node ? event.target : null)
      }
    },
    capture
  )
  doc.addEventListener(
    'pointercancel',
    () => {
      pointer = null
    },
    capture
  )
  doc.addEventListener(
    'keydown',
    (event) => {
      if (!content && event.key === 'Escape' && !event.isComposing) {
        event.preventDefault()
        dismiss()
        return
      }
      if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault()
      }
    },
    capture
  )
  const moved = (element: HTMLElement, previous: DOMRect, scroller: Node): boolean => {
    if (!scroller.contains(element)) {
      return false
    }
    const current = element.getBoundingClientRect()
    return current.x !== previous.x || current.y !== previous.y
  }
  doc.addEventListener(
    'scroll',
    (event) => {
      const scroller = event.target
      if (
        scroller instanceof Node &&
        (moved(trigger.element, initialTriggerRect, scroller) ||
          (scrollAnchor && initialInvokerRect && moved(scrollAnchor, initialInvokerRect, scroller)))
      ) {
        dismiss()
      }
    },
    capture
  )
  win?.addEventListener(
    'blur',
    () => {
      pointer = null
    },
    { signal: events.signal }
  )

  const interaction: LinkDiscoveryInteraction = {
    openedFromKeyboard: opening.detail === 0,
    attach: (element) => {
      content = element
    },
    select: (event, row) => {
      const canSelect =
        !closing &&
        trigger.isLive() &&
        event.isTrusted &&
        (event.detail === 0 ? content?.contains(row) : pointer?.row === row && pointer.released)
      if (!canSelect) {
        return false
      }
      dismiss(false)
      selected = true
      restoreFocus()
      return true
    },
    claimSelection: () => {
      const available = selected
      selected = false
      return available
    },
    dismiss,
    dispose,
    focus: (fromKeyboard) => {
      const row = fromKeyboard
        ? content?.querySelector<HTMLElement>('[data-link-popover-item]')
        : null
      ;(row ?? content)?.focus({ preventScroll: true })
    }
  }
  active = { trigger, interaction, isCurrent }
  stopTriggerWatch = trigger.subscribe?.(dismiss, check)
  stopObserving = onNewLinkPreferenceChoice(dismiss)
  return interaction
}
