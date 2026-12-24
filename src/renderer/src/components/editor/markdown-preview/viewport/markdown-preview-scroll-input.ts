import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'

export function listenMarkdownPreviewScrollInput(
  container: HTMLDivElement,
  cancel: (event: Event) => void
): () => void {
  const pointer = (event: PointerEvent): void => {
    if (!isEditableTarget(event.target)) {
      cancel(event)
    }
  }
  const keyboard = (event: KeyboardEvent): void => {
    if (
      !isEditableTarget(event.target) &&
      ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)
    ) {
      cancel(event)
    }
  }
  container.addEventListener('wheel', cancel, { passive: true })
  container.addEventListener('touchmove', cancel, { passive: true })
  container.addEventListener('pointerdown', pointer)
  container.addEventListener('keydown', keyboard)
  return () => {
    container.removeEventListener('wheel', cancel)
    container.removeEventListener('touchmove', cancel)
    container.removeEventListener('pointerdown', pointer)
    container.removeEventListener('keydown', keyboard)
  }
}

/** Calls back once the user moves the container; restores and plain clicks do not count. */
export function listenMarkdownPreviewUserScroll(
  container: HTMLDivElement,
  marks: ProgrammaticScrollMarks,
  onUserScroll: () => void
): () => void {
  let hasInput = false
  let isPressed = false
  const onInput = (event: Event): void => {
    if (event.type === 'pointerdown') {
      isPressed = true
    } else {
      hasInput = true
    }
  }
  // A finished click moves nothing itself; a scrollbar drag has already scrolled by its release.
  const onRelease = (): void => {
    isPressed = false
  }
  const onScroll = (event: Event): void => {
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
    if (!marks.consume(event, container.scrollTop, maxScrollTop) && (hasInput || isPressed)) {
      onUserScroll()
    }
  }
  const stopInput = listenMarkdownPreviewScrollInput(container, onInput)
  container.addEventListener('pointerup', onRelease)
  container.addEventListener('scroll', onScroll, { passive: true })
  return () => {
    stopInput()
    container.removeEventListener('pointerup', onRelease)
    container.removeEventListener('scroll', onScroll)
  }
}
