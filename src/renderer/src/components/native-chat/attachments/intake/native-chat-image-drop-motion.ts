import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'

/** Reuse the composer's validated thumbnail. Never reopen the dropped file for the animation. */
export function captureImageDropMotion(pane: HTMLElement, event: DragEvent): (id: string) => void {
  const { clientX, clientY } = event
  const deadline = performance.now() + 180
  return (id) => {
    const remaining = deadline - performance.now()
    if (
      remaining <= 0 ||
      !pane.isConnected ||
      !pane.animate ||
      !AbortSignal.timeout ||
      readPrefersReducedMotion()
    ) {
      return
    }
    const loaded = ({ target }: Event): void => {
      if (
        !(target instanceof HTMLImageElement) ||
        target.ariaHidden === 'true' ||
        target.parentElement?.dataset.composerImage !== id
      ) {
        return
      }
      pane.removeEventListener('load', loaded, true)
      const tile = target.closest('[data-native-chat-composer-attachments] > *')
      const rect = target.getBoundingClientRect()
      const bounds = pane.getBoundingClientRect()
      const dx = clientX - rect.left - rect.width / 2
      const dy = clientY - rect.top - rect.height / 2
      if (!tile || !rect.width || Math.hypot(dx, dy) < rect.width / 2) {
        return
      }
      const copy = target.cloneNode()
      if (!(copy instanceof HTMLImageElement)) {
        return
      }
      copy.className = 'pointer-events-none absolute z-30 rounded-md object-cover shadow-floating'
      copy.setAttribute('aria-hidden', 'true')
      copy.draggable = false
      Object.assign(copy.style, {
        left: `${rect.left - bounds.left}px`,
        top: `${rect.top - bounds.top}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`
      })
      pane.append(copy)
      const flight = copy.animate(
        [{ transform: `translate(${dx}px, ${dy}px) scale(1.12)` }, { transform: 'none' }],
        { duration: 230, easing: 'cubic-bezier(.2,.8,.2,1)' }
      )
      tile.animate([{ opacity: 0 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }], {
        duration: 230
      })
      flight.onfinish = flight.oncancel = () => copy.remove()
    }
    // Slow uploads settle in place, without replaying the drag after the user has moved on.
    pane.addEventListener('load', loaded, {
      capture: true,
      signal: AbortSignal.timeout(Math.ceil(remaining))
    })
  }
}
