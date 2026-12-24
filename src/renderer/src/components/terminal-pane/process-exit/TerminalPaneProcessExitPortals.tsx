import { Suspense, useState } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalPaneController } from '../controller/use-terminal-pane-controller'
import type { PaneProcessExit } from './pane-process-exit'

const TerminalProcessExitOverlay = lazy(() =>
  import('./TerminalProcessExitOverlay').then((module) => ({
    default: module.TerminalProcessExitOverlay
  }))
)

function PaneProcessExitPortalItem({
  pane,
  tabId,
  localProcessExit,
  onRestart,
  onClose
}: {
  pane: TerminalPaneController['managedPanes'][number]
  tabId: string
  localProcessExit: PaneProcessExit | undefined
  onRestart: (processExit: PaneProcessExit) => void
  onClose: (processExit: PaneProcessExit) => void
}): React.JSX.Element | null {
  const paneStart = useAppStoreEntry(
    'terminalPaneStartsByPaneKey',
    pane.leafId ? makePaneKey(tabId, pane.leafId) : null
  )
  // Optimistically hide the store-derived exited card once Restart is clicked until status leaves exited.
  const [dismissedExitedStart, setDismissedExitedStart] = useState<typeof paneStart>(undefined)
  const storeExitedHidden =
    paneStart !== undefined && paneStart.status === 'exited' && dismissedExitedStart === paneStart
  const inputClosedPtyId = localProcessExit?.ptyId
  const boundPtyId = useAppStoreEntry('terminalLayoutsByTabId', inputClosedPtyId ? tabId : null)
    ?.ptyIdsByLeafId?.[pane.leafId]
  const inputClosedPtyGone =
    inputClosedPtyId !== undefined &&
    (paneStart?.status === 'exited' ||
      (boundPtyId !== undefined && boundPtyId !== inputClosedPtyId))
  const processExit: PaneProcessExit | undefined =
    (inputClosedPtyGone ? undefined : localProcessExit) ??
    (paneStart?.status === 'exited' && !storeExitedHidden
      ? {
          paneId: pane.id,
          reason: 'ended',
          startup: null
        }
      : undefined)
  if (!processExit) {
    return null
  }
  return createPortal(
    <Suspense fallback={null}>
      <TerminalProcessExitOverlay
        processExit={processExit}
        onRestart={() => {
          if (paneStart?.status === 'exited') {
            setDismissedExitedStart(paneStart)
          }
          onRestart(processExit)
        }}
        onClose={() => onClose(processExit)}
      />
    </Suspense>,
    pane.container,
    `process-exit-${pane.id}`
  )
}

export function TerminalPaneProcessExitPortals({
  controller
}: {
  controller: TerminalPaneController
}): React.JSX.Element | null {
  const {
    handleCloseExitedPane,
    handleRestartExitedPane,
    isActive,
    managedPanes,
    paneProcessExitsByPaneId,
    tabId
  } = controller
  if (!isActive) {
    return null
  }
  return (
    <>
      {managedPanes.map((pane) => (
        <PaneProcessExitPortalItem
          key={`process-exit-${pane.id}`}
          pane={pane}
          tabId={tabId}
          localProcessExit={paneProcessExitsByPaneId[pane.id]}
          onRestart={handleRestartExitedPane}
          onClose={handleCloseExitedPane}
        />
      ))}
    </>
  )
}
