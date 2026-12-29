export type WorkspaceCleanupConfirmOpener = { kind: 'retry'; identity: string } | { kind: 'bulk' }

function findOpener(opener: WorkspaceCleanupConfirmOpener): HTMLElement | null {
  if (opener.kind === 'bulk') {
    return document.querySelector<HTMLElement>('[data-workspace-cleanup-bulk-delete]')
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-workspace-cleanup-retry]')) {
    if (element.dataset.workspaceCleanupRetry === opener.identity) {
      return element
    }
  }
  return null
}

export function findWorkspaceCleanupFocusFallback(scope: ParentNode): HTMLElement | null {
  return scope.querySelector<HTMLElement>(
    '[data-workspace-cleanup-bulk-delete]:not([disabled]), [data-workspace-cleanup-run-action], [data-workspace-cleanup-search]'
  )
}

/**
 * Back remounts the list, so focus returns to the control that opened confirmation once it
 * renders again. A disabled or scrolled-away opener falls back to the footer action.
 */
export function focusWorkspaceCleanupConfirmOpener(
  opener: WorkspaceCleanupConfirmOpener | null
): void {
  requestAnimationFrame(() => {
    const element = opener ? findOpener(opener) : null
    if (element && !element.hasAttribute('disabled')) {
      element.focus()
      return
    }
    findWorkspaceCleanupFocusFallback(document)?.focus()
  })
}
