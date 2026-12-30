import { Suspense } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { TerminalPaneGroups } from '../../../controller/terminal-pane-groups'

const TerminalSshReconnectOverlay = lazy(() =>
  import('./TerminalSshReconnectOverlay').then((module) => ({
    default: module.TerminalSshReconnectOverlay
  }))
)

export function TerminalPaneSshReconnectPortals({
  tabSurface,
  sshReconnect,
  activeView
}: Pick<
  TerminalPaneGroups,
  'tabSurface' | 'sshReconnect' | 'activeView'
>): React.JSX.Element | null {
  const { worktreeId } = tabSurface
  const {
    sshReconnectEnvironmentId,
    sshReconnectError,
    sshReconnectStatus,
    sshReconnectTargetId,
    sshReconnectTargetLabel,
    sshReconnectTargetRemoved
  } = sshReconnect
  const { managedPanes, showSshReconnectOverlay } = activeView
  if (!showSshReconnectOverlay || !sshReconnectTargetId || !sshReconnectStatus) {
    return null
  }
  return (
    <>
      {managedPanes.map((pane) =>
        createPortal(
          <Suspense fallback={null}>
            <TerminalSshReconnectOverlay
              targetId={sshReconnectTargetId}
              targetLabel={sshReconnectTargetLabel}
              status={sshReconnectStatus}
              error={sshReconnectError}
              targetRemoved={sshReconnectTargetRemoved}
              worktreeId={worktreeId}
              sshOwnerEnvironmentId={sshReconnectEnvironmentId}
            />
          </Suspense>,
          pane.container,
          `ssh-reconnect-${pane.id}`
        )
      )}
    </>
  )
}
