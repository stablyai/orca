export function returnFocusToCard(control: HTMLElement): void {
  const card = control.closest('[data-account-card]')
  if (!card) {
    return
  }
  requestAnimationFrame(() => {
    if (!card.isConnected) {
      return
    }
    const active = document.activeElement
    if (!active || active === document.body) {
      card.querySelector<HTMLElement>('[data-account-card-primary]')?.focus({ preventScroll: true })
    }
  })
}
