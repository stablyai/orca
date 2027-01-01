import { useSyncExternalStore, type ReactNode } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { usePageGeometry } from './reserved-regions.web'

/** Draws Home beside the screen it is given. */
type Panes = (screen: ReactNode) => ReactNode

let panes: Panes | null = null
const listeners = createListenerSet()

/** Home hands its two sides over as it loads: were the layout to import them, every computer's page would ship Home. */
export function provideHomePanes(next: Panes): void {
  panes = next
  listeners.notify()
}

/** Whether Home stands beside the screens it opens: the app's own page, on an iPhone Duo. */
export function useHasHomePanes(): boolean {
  const { directionPadAvailable } = usePageGeometry()
  return readPageComputers() !== null && directionPadAvailable === true
}

export function useHomePanes(): Panes | null {
  const provided = useSyncExternalStore(listeners.subscribe, () => panes)
  return useHasHomePanes() ? provided : null
}
