import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { MainPaneStartSession } from './main-pane-start-request-session'
import {
  adoptMainBinding,
  clearPaneStartFailure,
  showPaneStartFailure
} from './main-pane-start-wait'

/** Shows the pane unstarted; a later layout that names its terminal attaches it. Starts nothing. */
export function showPaneNotStartedYet(session: MainPaneStartSession, attach: () => void): void {
  showPaneStartFailure(session, 'terminal_not_started')
  const stop = (): void => {
    unsubscribe()
    const index = session.waitTeardowns.indexOf(stop)
    if (index !== -1) {
      session.waitTeardowns.splice(index, 1)
    }
  }
  const unsubscribe = subscribeAppStoreKeys(['terminalLayoutsByTabId'], () => {
    if (session.disposed || session.transport.getPtyId()) {
      stop()
      return
    }
    adoptMainBinding(session, useAppStore.getState())
    if (session.deps.restoredPtyIdByLeafId?.[session.pane.leafId]) {
      stop()
      clearPaneStartFailure(session, 'terminal_not_started')
      attach()
    }
  })
  session.waitTeardowns.push(stop)
}
