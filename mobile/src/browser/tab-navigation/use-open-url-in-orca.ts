import { useMemo } from 'react'
import { useBrowserBinaryScreencastGrant } from '../screencast/use-browser-binary-screencast-grant'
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
 * A browser tab needs both host screencast capability and the native binary screencast grant.
 */
export function useOpenUrlInOrca(
  controller: OpenUrlInOrcaController
): ((url: string) => void) | undefined {
  const binaryScreencastGranted = useBrowserBinaryScreencastGrant()
  const { handleCreateBrowserRef } = controller
  const canOpen =
    controller.client !== null &&
    controller.presentedConnState === 'connected' &&
    (!controller.isFloatingWorkspaceRoute || controller.browserHostSupport.floatingWorkspace) &&
    controller.browserScreencastSupported === true &&
    binaryScreencastGranted
  return useMemo(
    () => (canOpen ? (url: string) => void handleCreateBrowserRef.current?.(url) : undefined),
    [canOpen, handleCreateBrowserRef]
  )
}
