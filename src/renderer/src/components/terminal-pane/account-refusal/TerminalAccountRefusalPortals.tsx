import { Suspense } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { findDataAccountRefusal } from '#shared/agent-launch/environment/managed-data-account-resume'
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
        const refusal = findDataAccountRefusal(
          terminalErrorForPane(null, errors.terminalErrorsByPaneId, pane.id)?.error
        )
        return refusal
          ? createPortal(
              <Suspense fallback={null}>
                <TerminalAccountRefusalView
                  refusal={refusal}
                  lightSurface={appearance.titleUsesLightSurface}
                  background={appearance.paneTitleBackground}
                  onRetry={() => {
                    pane.terminal.focus()
                    return (
                      paneTransportsRef.current.get(pane.id)?.retryPaneOwner?.() ??
                      Promise.resolve(false)
                    )
                  }}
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
