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

/** When removing a card dropped focus, moves it to the nearest card still shown, else to its section. */
export function focusNearestCard(
  sectionId: string,
  removedId: string,
  accounts: readonly { id: string }[] = []
): void {
  const index = accounts.findIndex(({ id }) => id === removedId)
  const nearest = [...accounts.slice(index + 1), ...accounts.slice(0, index).toReversed()]
  requestAnimationFrame(() => {
    const section = document.getElementById(sectionId)
    const active = document.activeElement
    if (!section || (active && active !== document.body)) {
      return
    }
    const cards = new Map(
      Array.from(section.querySelectorAll<HTMLElement>('[data-saved-account]'), (card) => [
        card.dataset.savedAccount,
        card.querySelector<HTMLElement>('[data-account-card-primary]')
      ])
    )
    const targets = [
      ...nearest.map(({ id }) => cards.get(id)),
      section.querySelector<HTMLElement>('button:enabled'),
      // A search that matched only the removed account hides the whole section.
      document.querySelector<HTMLElement>('[data-account-search]')
    ]
    for (const target of targets) {
      target?.focus({ preventScroll: true })
      if (target && target === document.activeElement) {
        return
      }
    }
  })
}
