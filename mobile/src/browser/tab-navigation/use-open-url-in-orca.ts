import { useMemo } from 'react'
import type { MobileSessionController } from '../../session/use-mobile-session-controller'

export type OpenUrlInOrcaController = Pick<
  MobileSessionController,
  | 'client'
  | 'presentedConnState'
  | 'isFloatingWorkspaceRoute'
  | 'browserScreencastSupported'
  | 'browserHostSupport'
  | 'handleCreateBrowserRef'
>

/**
 * Opens a link as a browser tab in this workspace, or undefined where only the phone's browser fits.
 * A browser tab needs a connected host known to stream it in this workspace, so the sheet never
 * shows a choice that would refuse.
 */
export function useOpenUrlInOrca(
  controller: OpenUrlInOrcaController
): ((url: string) => void) | undefined {
  const { handleCreateBrowserRef } = controller
  const canOpen =
    controller.client !== null &&
    controller.presentedConnState === 'connected' &&
    (!controller.isFloatingWorkspaceRoute || controller.browserHostSupport.floatingWorkspace) &&
    controller.browserScreencastSupported === true
  return useMemo(
    () => (canOpen ? (url: string) => void handleCreateBrowserRef.current?.(url) : undefined),
    [canOpen, handleCreateBrowserRef]
  )
}
