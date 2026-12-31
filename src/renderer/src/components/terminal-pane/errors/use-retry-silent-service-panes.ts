import { useEffect, useRef } from 'react'
import { subscribeTerminalServiceReachable } from '../../shared/terminal-service-reachable'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import { isSilentDaemonError } from './terminal-error-display'

/** A pane held by the silent terminal service reopens, as its Retry would, once a service answers again. */
export function useRetrySilentServicePanes({
  paneTransportsRef,
  terminalErrorsByPaneId
}: Pick<TerminalPaneGroups['paneHost'], 'paneTransportsRef'> &
  Pick<TerminalPaneGroups['errors'], 'terminalErrorsByPaneId'>): void {
  // Not read from the errors later: dismissing one leaves its pane held.
  const heldTransportsRef = useRef(new WeakSet<object>())
  useEffect(() => {
    for (const [paneId, transport] of paneTransportsRef.current) {
      if (terminalErrorsByPaneId[paneId]?.some(({ message }) => isSilentDaemonError(message))) {
        heldTransportsRef.current.add(transport)
      }
    }
  }, [paneTransportsRef, terminalErrorsByPaneId])
  useEffect(
    () =>
      subscribeTerminalServiceReachable(() => {
        for (const transport of paneTransportsRef.current.values()) {
          if (heldTransportsRef.current.has(transport)) {
            // Null once the pane reopened on its own; a refused retry shows its own error on the pane.
            void transport.retryPaneOwner?.()?.catch(() => {})
          }
        }
      }),
    [paneTransportsRef]
  )
}
