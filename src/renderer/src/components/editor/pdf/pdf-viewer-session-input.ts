const USER_SCROLL_INPUT_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

export function watchUserScrollInput(container: HTMLElement, onInput: () => void): () => void {
  const handle = (event: Event): void => {
    const target = event.target
    const link =
      target instanceof Element && target.closest('.linkAnnotation[data-internal-link] a')
    if (event.type === 'pointerdown' && event.target !== container && !link) {
      return
    }
    if (event instanceof KeyboardEvent) {
      if (event.key === 'Enter' && link) {
        onInput()
        return
      }
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        return
      }
      if (
        ![
          'ArrowUp',
          'ArrowDown',
          'ArrowLeft',
          'ArrowRight',
          'PageUp',
          'PageDown',
          'Home',
          'End',
          ' '
        ].includes(event.key)
      ) {
        return
      }
    }
    onInput()
  }
  for (const type of USER_SCROLL_INPUT_EVENTS) {
    container.addEventListener(type, handle, { passive: true })
  }
  return () => {
    for (const type of USER_SCROLL_INPUT_EVENTS) {
      container.removeEventListener(type, handle)
    }
  }
}
