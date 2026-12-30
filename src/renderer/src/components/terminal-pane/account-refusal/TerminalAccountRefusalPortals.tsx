import { Suspense } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { DataAccountRefusal } from '#shared/agent-launch/environment/managed-data-account-resume'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import { terminalErrorForPane } from '../errors/terminal-error-accumulation'

const TerminalAccountRefusalView = lazy(() =>
  import('./TerminalAccountRefusalView').then((module) => ({
    default: module.TerminalAccountRefusalView
  }))
)

type RefusalGroups = Pick<
  TerminalPaneGroups,
  'tabSurface' | 'paneHost' | 'errors' | 'appearance' | 'activeView' | 'ptyCallbacks'
>

function PaneAccountRefusalPortal({
  pane,
  refusal,
  tabSurface,
  paneHost,
  appearance,
  ptyCallbacks
}: Omit<RefusalGroups, 'errors' | 'activeView'> & {
  pane: TerminalPaneGroups['activeView']['managedPanes'][number]
  refusal: DataAccountRefusal
}): React.JSX.Element {
  const start = useAppStoreEntry(
    'terminalPaneStartsByPaneKey',
    pane.leafId ? makePaneKey(tabSurface.tabId, pane.leafId) : null
  )
  return createPortal(
    <Suspense fallback={null}>
      <TerminalAccountRefusalView
        refusal={{ ...refusal, final: start?.final }}
        lightSurface={appearance.titleUsesLightSurface}
        background={appearance.paneTitleBackground}
        onRetry={async () => {
          const transport = paneHost.paneTransportsRef.current.get(pane.id)
          const outcome = await transport?.retryPaneOwner?.()
          if (outcome === 'running-elsewhere') {
            // The terminal behind says so.
            ptyCallbacks.onPaneStartedRef.current(pane.id)
          }
          return outcome === true
        }}
        onStarted={() => pane.terminal.focus()}
      />
    </Suspense>,
    pane.container,
    `account-refusal-${pane.id}`
  )
}

export function TerminalAccountRefusalPortals({
  errors,
  activeView,
  ...groups
}: RefusalGroups): React.JSX.Element {
  return (
    <>
      {activeView.managedPanes.map((pane) => {
        const refusal = terminalErrorForPane(
          null,
          errors.terminalErrorsByPaneId,
          pane.id
        )?.accountRefusal
        return refusal ? (
          <PaneAccountRefusalPortal key={pane.id} pane={pane} refusal={refusal} {...groups} />
        ) : null
      })}
    </>
  )
}
