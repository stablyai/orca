import { createListenerSet } from '../../../../../shared/collections/listener-set'

// Every accepted workspace activation, a reselect of the open one included, for views that end when
// the user goes anywhere (a store diff misses a reselect, which changes nothing). A refused open
// navigates nowhere, so it never signals.
const listeners = createListenerSet()

export const onWorkspaceActivation = listeners.subscribe

export function signalWorkspaceActivation(): void {
  listeners.notify()
}
