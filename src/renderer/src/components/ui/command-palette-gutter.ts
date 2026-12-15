const gutterByDialog = new WeakMap<HTMLElement, number>()

export function syncCommandPaletteGutterTarget(element: HTMLElement | null): void {
  if (!element) {
    return
  }
  const dialog = element.closest<HTMLElement>('[data-slot="command-dialog-content"]')
  const gutter = dialog ? (gutterByDialog.get(dialog) ?? 0) : 0
  if (gutter > 0) {
    element.style.setProperty('--palette-scrollbar-gutter', `${gutter}px`)
  }
}

export function observeCommandPaletteScrollbarGutter(list: HTMLDivElement): (() => void) | null {
  const dialog = list.closest<HTMLElement>('[data-slot="command-dialog-content"]')
  if (!dialog) {
    return null
  }
  const inputWrapper = dialog.querySelector<HTMLElement>('[data-cmdk-input-wrapper]')
  const footer = dialog.querySelector<HTMLElement>('[data-slot="palette-footer"]')
  // CSS fallback is 0px, so starting at 0 skips writes on overlay scrollbars and during glides.
  let lastGutter = 0
  gutterByDialog.set(dialog, 0)
  const syncGutter = (): void => {
    const gutter = Math.max(0, list.offsetWidth - list.clientWidth)
    if (gutter === lastGutter) {
      return
    }
    lastGutter = gutter
    gutterByDialog.set(dialog, gutter)
    const value = `${gutter}px`
    inputWrapper?.style.setProperty('--palette-scrollbar-gutter', value)
    for (const target of dialog.querySelectorAll<HTMLElement>(
      '[data-slot="palette-filter-chips"], [data-slot="palette-search-shortcut-card"]'
    )) {
      target.style.setProperty('--palette-scrollbar-gutter', value)
    }
    footer?.style.setProperty('--palette-scrollbar-gutter', value)
  }
  syncGutter()
  const observer = new ResizeObserver(syncGutter)
  observer.observe(list)
  return () => {
    observer.disconnect()
    gutterByDialog.delete(dialog)
  }
}
