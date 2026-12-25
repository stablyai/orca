import { useMemo } from 'react'
import type { MobileSessionController } from '../../session/use-mobile-session-controller'

export type OpenUrlInOrca = (url: string, onBusy?: (ready: Promise<boolean>) => void) => void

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
export function useOpenUrlInOrca(controller: OpenUrlInOrcaController): OpenUrlInOrca | undefined {
  const { handleCreateBrowserRef } = controller
  const canOpen =
    controller.client !== null &&
    controller.presentedConnState === 'connected' &&
    (!controller.isFloatingWorkspaceRoute || controller.browserHostSupport.floatingWorkspace) &&
    controller.browserScreencastSupported === true
  return useMemo<OpenUrlInOrca | undefined>(
    () => (canOpen ? (...args) => void handleCreateBrowserRef.current?.(...args) : undefined),
    [canOpen, handleCreateBrowserRef]
  )
}
