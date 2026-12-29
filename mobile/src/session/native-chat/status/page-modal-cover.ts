const MODAL = '[aria-modal="true"]'

export function isPageUnderModal(): boolean {
  return (
    typeof document !== 'undefined' &&
    // One kept by a hidden screen has no box.
    [...document.querySelectorAll(MODAL)].some((modal) => modal.getClientRects().length > 0)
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
