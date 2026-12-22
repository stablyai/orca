// Finds the dialog that covers the app. It clicks nothing.

/** Reads the title of the topmost modal dialog. */
function readOpenDialog() {
  const text = (node) => node?.textContent.replace(/\s+/g, ' ').trim()
  const shell = document.querySelector('[data-quibo-shell]')
  // Only a modal has a backdrop; popovers and side panels do not.
  const covered = document.querySelector(
    ':is([data-slot="dialog-overlay"], [data-slot="sheet-overlay"]):not([data-state="closed"])'
  )
  const surfaces = covered
    ? '[data-slot="dialog-content"], [data-slot="sheet-content"], [aria-modal="true"]'
    : '[aria-modal="true"]'
  const dialog = [...document.querySelectorAll(surfaces)].findLast(
    (node) =>
      node.dataset.state !== 'closed' &&
      !shell?.contains(node) &&
      !node.closest('[aria-hidden="true"], [inert]') &&
      node.checkVisibility()
  )
  if (!dialog) {
    return null
  }
  const heading = document.getElementById(dialog.getAttribute('aria-labelledby'))
  return text(heading) || dialog.getAttribute('aria-label') || 'untitled'
}

/** Title of the dialog that covers the app, or null. */
export const findOpenDialog = (page) => page.evaluate(readOpenDialog)

export const describeOpenDialog = (title) => `a dialog is open: ${title}`
