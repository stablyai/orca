import { isEditableTarget, isSelectAllShortcut } from '@/lib/text-input/focus/editable-target'

const READING_AREA =
  '.markdown-preview > .markdown-body, [data-native-chat-scroll], [data-ipynb-cells]'

let lastPressed: WeakRef<Element> | null = null

function findReadingArea(): Element | null {
  const focused = document.activeElement
  // A focused frame (HTML output, chat app) keeps the native action, which selects inside it.
  if (!focused || isEditableTarget(focused) || focused instanceof HTMLIFrameElement) {
    return null
  }
  // A click on plain text can leave the focus on the page or on a container around the area.
  const pressed = lastPressed?.deref()
  return (
    focused.closest(READING_AREA) ??
    [...focused.children].find((child) => child.matches(READING_AREA)) ??
    (pressed && focused.contains(pressed) ? pressed.closest(READING_AREA) : null)
  )
}

/** Selects the document or conversation being read; false leaves Select all to the browser. */
export function selectAllInReadingArea(): boolean {
  const area = findReadingArea()
  if (!area?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
    return false
  }
  window.getSelection()?.selectAllChildren(area)
  return true
}

export function installReadingAreaSelectAll(): () => void {
  const onPointerDown = (event: PointerEvent): void => {
    lastPressed = event.target instanceof Element ? new WeakRef(event.target) : null
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!event.defaultPrevented && isSelectAllShortcut(event) && selectAllInReadingArea()) {
      event.preventDefault()
    }
  }
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('keydown', onKeyDown)
  return () => {
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('keydown', onKeyDown)
  }
}
