import { useEffect } from 'react'
import { subscribeTerminalServiceRestarted } from '../../shared/terminal-service-restarted'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import { isSilentDaemonError } from './terminal-error-display'

/** A pane held by the silent terminal service reopens, as its Retry would, once a restart ended that service. */
export function useRetrySilentServicePanes({
  paneTransportsRef,
  terminalErrorsByPaneId
}: Pick<TerminalPaneGroups['paneHost'], 'paneTransportsRef'> &
  Pick<TerminalPaneGroups['errors'], 'terminalErrorsByPaneId'>): void {
  useEffect(
    () =>
      subscribeTerminalServiceRestarted(() => {
        for (const [paneId, transport] of paneTransportsRef.current) {
          if (terminalErrorsByPaneId[paneId]?.some(({ message }) => isSilentDaemonError(message))) {
            // A refused retry shows its own error on the pane.
            void transport.retryPaneOwner?.()?.catch(() => {})
          }
        }
      }),
    [paneTransportsRef, terminalErrorsByPaneId]
  )
}
