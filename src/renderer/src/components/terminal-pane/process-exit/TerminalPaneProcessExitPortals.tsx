import { Suspense, useState } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import type {
  PaneAgentRestartMode,
  PaneAgentRestartResult
} from '../../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'
import type { PaneProcessExit } from './pane-process-exit'

const TerminalAgentEndedOverlay = lazy(() =>
  import('../agent-exit/TerminalAgentEndedOverlay').then((module) => ({
    default: module.TerminalAgentEndedOverlay
  }))
)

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
  onRestartAgent,
  onClose
}: {
  pane: TerminalPaneGroups['activeView']['managedPanes'][number]
  tabId: string
  localProcessExit: PaneProcessExit | undefined
  onRestart: (processExit: PaneProcessExit) => void
  onRestartAgent: (
    processExit: PaneProcessExit,
    mode: PaneAgentRestartMode
  ) => Promise<PaneAgentRestartResult>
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
  const processExit: PaneProcessExit | undefined =
    (localProcessExit?.dismissed ? undefined : localProcessExit) ??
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
      {processExit.endedAgent ? (
        <TerminalAgentEndedOverlay
          endedAgent={processExit.endedAgent}
          exitCode={processExit.exitCode}
          onRestartAgent={(mode) => onRestartAgent(processExit, mode)}
          onClose={() => onClose(processExit)}
        />
      ) : (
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
      )}
    </Suspense>,
    pane.container,
    `process-exit-${pane.id}`
  )
}

export function TerminalPaneProcessExitPortals({
  tabSurface,
  paneProcess,
  processExitActions,
  activeView
}: Pick<
  TerminalPaneGroups,
  'tabSurface' | 'paneProcess' | 'processExitActions' | 'activeView'
>): React.JSX.Element | null {
  const { isActive, tabId } = tabSurface
  const { paneProcessExitsByPaneId } = paneProcess
  const { handleCloseExitedPane, handleRestartExitedPane, handleRestartExitedPaneAgent } =
    processExitActions
  const { managedPanes } = activeView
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
          onRestartAgent={handleRestartExitedPaneAgent}
          onClose={handleCloseExitedPane}
        />
      ))}
    </>
  )
}
