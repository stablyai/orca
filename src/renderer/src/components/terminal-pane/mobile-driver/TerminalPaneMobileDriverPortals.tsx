import { createPortal } from 'react-dom'
import { getMeasurablePaneFitDimensions } from '@/lib/pane-manager/terminal-fit/pane-fit-measurability'
import { claimRemoteDesktopViewport } from '../viewport/remote-desktop-viewport-claim'
import { MobileDriverOverlay } from './MobileDriverOverlay'
import { HeldPaneRemoteViewportChip } from './RemoteViewportHeldChip'
import { OrcaAwayPaneLabel } from './OrcaAwayPaneLabel'
import { useOrcaAwayGap } from '@/runtime/orca-away/orca-away-status'
import { getDriverForPty } from '../../../lib/pane-manager/mobile-driver-state'
import { getFitOverrideForPty } from '../../../lib/pane-manager/terminal-fit/mobile-fit-overrides'
import { shouldShowMobileDriverOverlay } from './mobile-driver-overlay-visibility'
import { shouldChatTakeOverMobileSurface } from '../../native-chat/host-access/native-chat-send-eligibility'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function TerminalPaneMobileDriverPortals({
  tabSurface,
  paneHost,
  search,
  chat,
  paneActions,
  activeView
}: Pick<
  TerminalPaneGroups,
  'tabSurface' | 'paneHost' | 'search' | 'chat' | 'paneActions' | 'activeView'
>): React.JSX.Element | null {
  const { isActive, isVisible } = tabSurface
  const { paneTransportsRef } = paneHost
  const { searchOpen } = search
  const { chatLeafId, effectiveChatViewMode } = chat
  const { restoreAllTerminalFits, restorePaneTerminalFit } = paneActions
  const { activePane, managedPanes } = activeView
  const orcaAwayGap = useOrcaAwayGap()
  if (!isActive && !isVisible) {
    return null
  }
  return (
    <>
      {managedPanes.map((pane) => {
        const transport = paneTransportsRef.current.get(pane.id)
        const ptyId = transport?.getPtyId()
        const paneSurface =
          effectiveChatViewMode && pane.leafId === chatLeafId ? 'chat' : 'terminal'
        const findCoversCorner = searchOpen && activePane?.id === pane.id
        const orcaAwayLabel =
          orcaAwayGap !== null && paneSurface === 'terminal' && !findCoversCorner
            ? createPortal(
                <OrcaAwayPaneLabel pane={pane} gap={orcaAwayGap} />,
                pane.container,
                `orca-away-${pane.id}`
              )
            : null
        // Before the phone's banner too: nothing on it can work until Orca is back.
        if (!ptyId || orcaAwayLabel) {
          return orcaAwayLabel
        }
        const driver = getDriverForPty(ptyId)
        const fitOverride = getFitOverrideForPty(ptyId)
        const fitMode = fitOverride?.mode ?? null
        const hasFitOverride = fitMode === 'mobile-fit'
        if (!shouldShowMobileDriverOverlay(driver.kind, fitMode)) {
          // Only held terminal panes mount the measuring chip; it yields the corner to an open find bar.
          if (
            fitMode !== 'remote-desktop-fit' ||
            !fitOverride ||
            paneSurface !== 'terminal' ||
            findCoversCorner ||
            // Why: a fresh pane's auto-claim is answered within a round trip; the hold before it is not a peer's.
            transport?.isViewportClaimInFlight?.()
          ) {
            return null
          }
          return createPortal(
            <HeldPaneRemoteViewportChip
              key={`remote-viewport-held-${pane.id}-${ptyId}`}
              pane={pane}
              ownerGrid={fitOverride}
              onFitHere={(grid) => {
                // The renderer can change without triggering the chip's ResizeObserver.
                claimRemoteDesktopViewport(
                  pane,
                  transport,
                  getMeasurablePaneFitDimensions(pane),
                  grid
                )
                pane.terminal.focus()
              }}
            />,
            pane.container,
            `remote-viewport-held-${pane.id}`
          )
        }
        if (shouldChatTakeOverMobileSurface(paneSurface)) {
          return null
        }
        return createPortal(
          <MobileDriverOverlay
            key={`mobile-driver-${pane.id}-${ptyId}`}
            driver={driver}
            hasFitOverride={hasFitOverride}
            rootClassName="mobile-driver-banner"
            onAction={() => restorePaneTerminalFit(pane, ptyId)}
            onAllAction={() => restoreAllTerminalFits(pane, driver.kind === 'mobile')}
          />,
          pane.container,
          `mobile-driver-banner-${pane.id}`
        )
      })}
    </>
  )
}
