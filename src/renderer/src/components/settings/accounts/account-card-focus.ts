function returnFocus(control: HTMLElement, container: string, target: string): void {
  const owner = control.closest(container)
  if (!owner) {
    return
  }
  requestAnimationFrame(() => {
    if (!owner.isConnected) {
      return
    }
    const active = document.activeElement
    // A button that turned itself off still counts as focused in this frame and loses it right after.
    if (!active || active === document.body || active.matches(':disabled')) {
      owner.querySelector<HTMLElement>(target)?.focus({ preventScroll: true })
    }
  })
}

export function returnFocusToCard(control: HTMLElement): void {
  returnFocus(control, '[data-account-card]', '[data-account-card-primary]')
}

/** For a control on a closed provider's row that goes away when it is used. */
export function returnFocusToProvider(control: HTMLElement): void {
  returnFocus(control, '[data-slot="collapsible"]', '[data-slot="collapsible-trigger"]')
}
