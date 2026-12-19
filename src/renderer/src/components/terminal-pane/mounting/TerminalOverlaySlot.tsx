import { memo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAppStore } from '../../../store/index'
import { isProvenProcessExit } from '../../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { RetainedPaneHost } from '../../tab-group/retained-pane/RetainedPaneHost'
import type { ActivityTerminalPortalTarget } from '../../activity/terminal-portal/activity-terminal-portal'
import TerminalPane from '../TerminalPane'
import type { SchedulePanePrewarm } from '@/lib/pane-manager/terminal-rendering/pane-webgl-prewarm'
import { closeTerminalTab } from '../../terminal/tab-lifecycle/terminal-tab-actions'
import { shouldDeferParkedPtyExitTabClose } from '../parking/output-watchers/terminal-parked-tab-watchers'

type TerminalOverlaySlotProps = {
  terminalTabId: string
  terminalGeneration: number | undefined
  worktreeId: string
  worktreePath: string
  startupCwd: string | undefined
  groupId: string | undefined
  isWorktreeActive: boolean
  isVisible: boolean
  isActive: boolean
  /** Hover prewarm of a hidden reveal target. */
  hiddenPrewarm?: 'layout' | SchedulePanePrewarm | null
  /** Its group is one of several and not the focused one. */
  unfocusedSplitGroup?: boolean
  activityTerminalPortal: ActivityTerminalPortalTarget | null
  tabAreaUnsplit?: boolean
  onFocusOwningGroup: ((groupId: string) => void) | undefined
  consumeSuppressedPtyExit: (ptyId: string) => boolean
  /** Read when a close is requested; the returned reaction runs once it lands. */
  captureEmptiedReaction: () => () => void
}

export const TerminalOverlaySlot = memo(function TerminalOverlaySlot({
  terminalTabId,
  terminalGeneration,
  worktreeId,
  worktreePath,
  startupCwd,
  groupId,
  isWorktreeActive,
  isVisible,
  isActive,
  hiddenPrewarm = null,
  unfocusedSplitGroup = false,
  activityTerminalPortal,
  tabAreaUnsplit = false,
  onFocusOwningGroup,
  consumeSuppressedPtyExit,
  captureEmptiedReaction
}: TerminalOverlaySlotProps): React.JSX.Element {
  const [shouldMeasureHiddenStartup, setShouldMeasureHiddenStartup] = useState(
    () => useAppStore.getState().pendingStartupByTabId[terminalTabId] !== undefined
  )
  if (isVisible && shouldMeasureHiddenStartup) {
    setShouldMeasureHiddenStartup(false)
  }

  // Drop with the reveal in one render, or a later lease release re-runs resume and steals focus.
  const prewarm = isVisible || activityTerminalPortal !== null ? null : hiddenPrewarm
  const terminalPane = (
    <TerminalPane
      key={`${terminalTabId}-${terminalGeneration ?? 0}`}
      tabId={terminalTabId}
      worktreeId={worktreeId}
      cwd={startupCwd ?? worktreePath}
      isActive={isActive || activityTerminalPortal?.active === true}
      // Retain TerminalPane outside reparented group subtrees to preserve TUI state; visibility still throttles hidden rendering.
      isVisible={isVisible || activityTerminalPortal !== null}
      isWorktreeActive={isWorktreeActive || activityTerminalPortal !== null}
      isolatedPaneKey={activityTerminalPortal?.paneKey ?? null}
      measureWhileHidden={prewarm !== null}
      warmRendererWhileHidden={typeof prewarm === 'function' ? prewarm : undefined}
      onPtyExit={(ptyId, exitCode) => {
        if (consumeSuppressedPtyExit(ptyId)) {
          return
        }
        // A synthetic host-loss exit is not evidence that the user closed the tab.
        if (exitCode !== undefined && !isProvenProcessExit(exitCode)) {
          useAppStore.getState().markUnverifiedPtyLoss(terminalTabId)
          return
        }
        // Parked multi-leaf tabs have no PaneManager; defer dead-leaf handling until reveal rather than close live siblings.
        if (shouldDeferParkedPtyExitTabClose(terminalTabId, ptyId)) {
          return
        }
        closeTerminalTab(terminalTabId, {
          reason: 'pty-exit',
          lifecyclePtyId: ptyId,
          onClosed: captureEmptiedReaction()
        })
      }}
      onCloseTab={(reason) => {
        // Use the guarded close path so pinned terminals still require confirmation.
        closeTerminalTab(terminalTabId, { reason, onClosed: captureEmptiedReaction() })
      }}
    />
  )

  if (activityTerminalPortal) {
    return createPortal(
      terminalPane,
      activityTerminalPortal.target,
      `activity-terminal-${terminalTabId}`
    )
  }

  return (
    <RetainedPaneHost
      worktreeId={worktreeId}
      groupId={groupId}
      isVisible={isVisible}
      measureWhileHidden={shouldMeasureHiddenStartup || prewarm !== null}
      fitTerminal
      unfocusedSplitGroup={unfocusedSplitGroup}
      data-terminal-overlay-tab-id={terminalTabId}
      data-tab-area-unsplit={tabAreaUnsplit ? '' : undefined}
      onFocusOwningGroup={onFocusOwningGroup}
    >
      {terminalPane}
    </RetainedPaneHost>
  )
})
