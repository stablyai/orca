import { Suspense } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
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
  activeView
}: Pick<
  TerminalPaneGroups,
  'paneHost' | 'errors' | 'appearance' | 'activeView'
>): React.JSX.Element {
  const { paneTransportsRef } = paneHost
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
                  lightSurface={appearance.titleUsesLightSurface}
                  background={appearance.paneTitleBackground}
                  onRetry={async () =>
                    (await paneTransportsRef.current.get(pane.id)?.retryPaneOwner?.()) === true
                  }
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
