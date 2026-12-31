/**
 * Lets a pointer pick a menu item only if its press began on it: items move while usage loads.
 * Clicks from keys, scripts and assistive tools carry no pressing pointer's id, so they always pick.
 */
export function keepPressOnItem(content: HTMLElement | null): (() => void) | undefined {
  if (!content) {
    return undefined
  }
  const itemAt = (target: EventTarget | null): Element =>
    (target instanceof Element && target.closest('[role=menuitem]')) || content
  /** Per pointer; a press outside the menu has no entry and may end on any item. */
  const pressedItems = new Map<number, Element>()
  const onPress = ({ pointerId, target }: PointerEvent): void => {
    if (target instanceof Node && content.contains(target)) {
      pressedItems.set(pointerId, itemAt(target))
    } else {
      pressedItems.delete(pointerId)
    }
  }
  const endedElsewhere = ({ pointerId, target }: PointerEvent): boolean => {
    const pressed = pressedItems.get(pointerId)
    return pressed !== undefined && pressed !== itemAt(target)
  }
  const onRelease = (event: PointerEvent): void => {
    if (endedElsewhere(event)) {
      // Keeps the menu from clicking the item under the release by itself.
      event.preventDefault()
    }
  }
  const onClick = (event: PointerEvent): void => {
    if (endedElsewhere(event)) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  const { ownerDocument } = content
  ownerDocument.addEventListener('pointerdown', onPress, true)
  content.addEventListener('pointerup', onRelease, true)
  content.addEventListener('click', onClick, true)
  return () => {
    ownerDocument.removeEventListener('pointerdown', onPress, true)
    content.removeEventListener('pointerup', onRelease, true)
    content.removeEventListener('click', onClick, true)
  }
}
