const GLIDE_ID = 'hover-card-glide'
const GLIDE_MS = 150

/** Moves a card that replaces `previous` over from its place, so switching rows reads as one card. */
export function glideHoverCard(previous: HTMLElement | null, next: HTMLElement | null): void {
  // A card reopened mid-exit may still be hidden by the glide that replaced it.
  for (const animation of next?.getAnimations() ?? []) {
    if (animation.id === GLIDE_ID) {
      animation.cancel()
    }
  }
  if (
    !previous?.isConnected ||
    // Still held open, e.g. while its title is being renamed.
    previous.dataset.state !== 'closed' ||
    !next?.parentElement ||
    previous.dataset.side !== next.dataset.side ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return
  }
  const from = previous.getBoundingClientRect()
  // The positioned wrapper, which the card's own enter animation doesn't scale.
  const to = next.parentElement.getBoundingClientRect()
  previous.animate({ opacity: [0, 0] }, { id: GLIDE_ID, duration: GLIDE_MS })
  next.animate(
    {
      opacity: [1, 1],
      transform: [`translate(${from.left - to.left}px, ${from.top - to.top}px)`, 'none']
    },
    { id: GLIDE_ID, duration: GLIDE_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' }
  )
}
