import { createPortal } from 'react-dom'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import CodexRestartChip from '../account-restart/CodexRestartChip'
import { CodexSharedServerBanner } from '../provider-notices/codex-server-isolation/CodexSharedServerBanner'
import { ClaudeOldTerminalBanner } from '../provider-notices/claude-account-shell/ClaudeOldTerminalBanner'
import { ClaudeDiffPanelNoticeBanner } from '../provider-notices/claude-diff-panel/ClaudeDiffPanelNoticeBanner'
import { NewerDaemonHoldBanner } from '../session-restore/newer-daemon/NewerDaemonHoldBanner'
import { ManualRecoveryBanner } from '../render-health/recovery/ManualRecoveryBanner'
import { WorkerAutoCloseBanner } from '../worker-lifetime/WorkerAutoCloseBanner'
import { TerminalAgentExitBanner } from '../agent-exit/TerminalAgentExitBanner'
import { WslDistroStoppedHoldCard } from '../session-restore/wsl-distro/WslDistroStoppedHoldCard'
import type { TerminalPaneGroups } from './terminal-pane-groups'

export function TerminalPaneCodexRestartPortals({
  tabSurface,
  paneHost,
  savedTab,
  activeView,
  chatView
}: Pick<
  TerminalPaneGroups,
  'tabSurface' | 'paneHost' | 'savedTab' | 'activeView' | 'chatView'
>): React.JSX.Element {
  const { isActive, isVisible, tabId, worktreeId } = tabSurface
  const { managerRef, paneTransportsRef } = paneHost
  const { savedLayout } = savedTab
  const { activePane, managedPanes } = activeView
  const { chatPane } = chatView
  return (
    <>
      {managedPanes.map((pane) => {
        // Why the saved fallback: a restored pane's transport has no pty id until it reattaches.
        const ptyId =
          paneTransportsRef.current.get(pane.id)?.getPtyId() ??
          savedLayout.ptyIdsByLeafId?.[pane.leafId]
        const holdBanner = (
          <>
            <NewerDaemonHoldBanner
              key={`newer-daemon-hold-${pane.id}-${ptyId}`}
              tabId={tabId}
              leafId={pane.leafId}
            />
            <ManualRecoveryBanner
              key={`manual-recovery-${pane.id}`}
              tabId={tabId}
              leafId={pane.leafId}
            />
            <WslDistroStoppedHoldCard
              key={`wsl-distro-stopped-hold-${pane.id}`}
              tabId={tabId}
              leafId={pane.leafId}
            />
          </>
        )
        if (!ptyId) {
          // A server's held pane has no terminal handle to bind until it reopens.
          return createPortal(holdBanner, pane.container, `codex-restart-${pane.id}`)
        }
        return createPortal(
          <>
            <CodexRestartChip
              key={`codex-restart-${pane.id}-${ptyId}`}
              isVisible={isVisible}
              ptyId={ptyId}
              onReturnFocus={() => {
                managerRef.current?.setActivePane(pane.id, { focus: false })
                focusTerminalTabSurface(tabId, pane.leafId)
              }}
              shouldFocus={isActive && isVisible && activePane?.id === pane.id}
            />
            <CodexSharedServerBanner
              key={`codex-shared-server-${pane.id}-${ptyId}`}
              ptyId={ptyId}
              tabId={tabId}
              leafId={pane.leafId}
            />
            <ClaudeOldTerminalBanner
              key={`claude-old-terminal-${pane.id}-${ptyId}`}
              ptyId={ptyId}
              tabId={tabId}
              leafId={pane.leafId}
            />
            <ClaudeDiffPanelNoticeBanner
              key={`claude-diff-panel-notice-${pane.id}-${ptyId}`}
              ptyId={ptyId}
              tabId={tabId}
              leafId={pane.leafId}
              container={pane.container}
            />
            {pane.leafId === chatPane?.leafId ? null : (
              // A chat over this pane shows its own exit notice.
              <TerminalAgentExitBanner
                key={`agent-exit-${pane.id}`}
                tabId={tabId}
                leafId={pane.leafId}
              />
            )}
            <WorkerAutoCloseBanner
              key={`worker-auto-close-${pane.id}`}
              tabId={tabId}
              leafId={pane.leafId}
              worktreeId={worktreeId}
              isVisible={isVisible}
            />
            {holdBanner}
          </>,
          pane.container,
          `codex-restart-${pane.id}`
        )
      })}
    </>
  )
}
