import { Suspense } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import { offersPaneOwnerRetry } from '../pty-connection/host-ownership/pane-owner-recovery'
import { terminalErrorForPane } from '../errors/terminal-error-accumulation'

const TerminalAccountRefusalView = lazy(() =>
  import('./TerminalAccountRefusalView').then((module) => ({
    default: module.TerminalAccountRefusalView
  }))
)

export function TerminalAccountRefusalPortals({
  paneHost,
  errors,
  appearance,
  activeView,
  ptyCallbacks
}: Pick<
  TerminalPaneGroups,
  'paneHost' | 'errors' | 'appearance' | 'activeView' | 'ptyCallbacks'
>): React.JSX.Element {
  const { paneTransportsRef } = paneHost
  const { onPaneStartedRef } = ptyCallbacks
  return (
    <>
      {activeView.managedPanes.map((pane) => {
        const refusal = terminalErrorForPane(
          null,
          errors.terminalErrorsByPaneId,
          pane.id
        )?.accountRefusal
        return refusal
          ? createPortal(
              <Suspense fallback={null}>
                <TerminalAccountRefusalView
                  refusal={refusal}
                  canRetry={() => offersPaneOwnerRetry(paneTransportsRef.current.get(pane.id))}
                  lightSurface={appearance.titleUsesLightSurface}
                  background={appearance.paneTitleBackground}
                  onRetry={async () => {
                    const outcome = await paneTransportsRef.current.get(pane.id)?.retryPaneOwner?.()
                    if (outcome === 'running-elsewhere') {
                      // The terminal behind says so.
                      onPaneStartedRef.current(pane.id)
                    }
                    return outcome === true
                  }}
                  onStarted={() => pane.terminal.focus()}
                />
              </Suspense>,
              pane.container,
              `account-refusal-${pane.id}`
            )
          : null
      })}
    </>
  )
}
