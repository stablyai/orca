const MODAL = '[aria-modal="true"]'

export function isPageUnderModal(): boolean {
  return (
    typeof document !== 'undefined' &&
    // One inside a hidden screen has no box; a covered screen's sheet keeps its box but is not visible.
    [...document.querySelectorAll(MODAL)].some(
      (modal) =>
        modal.getClientRects().length > 0 && getComputedStyle(modal).visibility !== 'hidden'
    )
  )
}

export function onPageModalClosed(listener: () => void): () => void {
  const observer = new MutationObserver(() => {
    if (!isPageUnderModal()) {
      observer.disconnect()
      listener()
    }
  })
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributeFilter: ['aria-modal', 'class', 'style']
  })
  return () => observer.disconnect()
}
