const REVEAL_TRIES = 30

/** Scrolls the Fleet page to a host's card or worker row once the page has rendered it. */
export function revealFleetHost(environmentId: string, tries = REVEAL_TRIES): void {
  window.requestAnimationFrame(() => {
    const id = CSS.escape(environmentId)
    const card = document.querySelector(
      `[data-fleet-host="${id}"], [data-fleet-worker="${id}"], [data-fleet-remote-host="${id}"]`
    )
    if (card) {
      card.scrollIntoView({ block: 'nearest' })
      return
    }
    if (tries > 1) {
      window.setTimeout(() => revealFleetHost(environmentId, tries - 1), 100)
    }
  })
}
