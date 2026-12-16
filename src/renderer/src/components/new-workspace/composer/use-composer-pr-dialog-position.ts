import { useLayoutEffect, type RefObject } from 'react'

export function useComposerPrDialogPosition(
  composerRef: RefObject<HTMLDivElement | null> | undefined,
  active: boolean
): void {
  useLayoutEffect(() => {
    const dialog = active
      ? composerRef?.current?.closest<HTMLElement>('[data-slot="dialog-content"]')
      : null
    const view = dialog?.ownerDocument.defaultView
    if (!dialog || !view) {
      return
    }
    const previous = {
      top: dialog.style.top,
      translate: dialog.style.translate,
      maxHeight: dialog.style.maxHeight
    }
    const topFraction = Math.max(0, dialog.getBoundingClientRect().top) / view.innerHeight
    // Keep the matched composer's top in place while its settings grow downward.
    const position = (): void => {
      const top = topFraction * view.innerHeight
      dialog.style.top = `${top}px`
      dialog.style.translate = '-50% 0'
      dialog.style.maxHeight = `min(720px, calc(100dvh - ${top}px - 1.5rem))`
    }
    position()
    view.addEventListener('resize', position)
    return () => {
      view.removeEventListener('resize', position)
      Object.assign(dialog.style, previous)
    }
  }, [active, composerRef])
}
