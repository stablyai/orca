import { recordSocketDeadlineAppState } from '../../../transport/connection/socket-deadline-clock'

/** Tells the page's clocks when it can't be seen, as AppState does for the app. Returns its stop. */
export function followPageVisibility(page: EventTarget & { readonly hidden: boolean }): () => void {
  const record = () => recordSocketDeadlineAppState(page.hidden ? 'background' : 'active')
  record()
  page.addEventListener('visibilitychange', record)
  return () => page.removeEventListener('visibilitychange', record)
}
