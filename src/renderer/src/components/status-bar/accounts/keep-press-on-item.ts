/** Lets a click pick a menu item only if the press began on it: items move while usage loads. */
export function keepPressOnItem(content: HTMLElement | null): (() => void) | undefined {
  if (!content) {
    return undefined
  }
  const itemAt = (target: EventTarget | null): Element =>
    (target instanceof Element && target.closest('[role=menuitem]')) || content
  /** Null after a press outside the menu, which may end on any item, and for keys and assistive tools. */
  let pressed: Element | null = null
  const onPress = ({ target }: Event): void => {
    pressed = target instanceof Node && content.contains(target) ? itemAt(target) : null
  }
  const onPressEnd = ({ type, target }: Event): void => {
    // A release in the menu still has its click to come.
    if (type !== 'pointerup' || !(target instanceof Node && content.contains(target))) {
      pressed = null
    }
  }
  // A press without a click of its own, such as middle-click scrolling, is over once no button is held.
  const onMove = ({ buttons }: PointerEvent): void => {
    if (buttons === 0) {
      pressed = null
    }
  }
  const onClick = (event: Event): void => {
    if (pressed && pressed !== itemAt(event.target)) {
      event.preventDefault()
      event.stopPropagation()
    }
    pressed = null
  }
  const pressEnds = ['pointerup', 'pointercancel', 'auxclick', 'keydown'] as const
  const { ownerDocument } = content
  ownerDocument.addEventListener('pointerdown', onPress, true)
  for (const type of pressEnds) {
    ownerDocument.addEventListener(type, onPressEnd, true)
  }
  ownerDocument.addEventListener('pointermove', onMove, true)
  content.addEventListener('click', onClick, true)
  return () => {
    ownerDocument.removeEventListener('pointerdown', onPress, true)
    for (const type of pressEnds) {
      ownerDocument.removeEventListener(type, onPressEnd, true)
    }
    ownerDocument.removeEventListener('pointermove', onMove, true)
    content.removeEventListener('click', onClick, true)
  }
}
