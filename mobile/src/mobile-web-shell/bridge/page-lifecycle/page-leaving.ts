import { onPageAppInactive } from './bridge-app-inactive'

/** Runs the listener as the page leaves the screen, before the stores flush what it adds. */
export function onPageLeaving(listener: () => void): () => void {
  const stopInactive = onPageAppInactive(listener)
  if (typeof document === 'undefined') {
    return stopInactive
  }
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      listener()
    }
  }
  // The stores listen on the document; capturing on the window runs first.
  window.addEventListener('visibilitychange', onVisibility, true)
  return () => {
    stopInactive()
    window.removeEventListener('visibilitychange', onVisibility, true)
  }
}
