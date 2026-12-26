import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { useMemo } from 'react'

export type OpenUrlInOrca = (url: string, onBusy?: (ready: Promise<boolean>) => void) => void

export type OpenUrlInOrcaController = Pick<
  MobileSessionGroups,
  'route' | 'connection' | 'selection' | 'hostFeatures' | 'presentation'
>

/**
 * Opens a link as a browser tab in this workspace, or undefined where only the phone's browser fits.
 * A browser tab needs a connected host known to stream it in this workspace, so the sheet never
 * shows a choice that would refuse.
 */
export function useOpenUrlInOrca(controller: OpenUrlInOrcaController): OpenUrlInOrca | undefined {
  const { handleCreateBrowserRef } = controller.selection
  const canOpen =
    controller.connection.client !== null &&
    controller.presentation.presentedConnState === 'connected' &&
    (!controller.route.isFloatingWorkspaceRoute ||
      controller.hostFeatures.browserHostSupport.floatingWorkspace) &&
    controller.hostFeatures.browserScreencastSupported === true
  return useMemo<OpenUrlInOrca | undefined>(
    () => (canOpen ? (...args) => void handleCreateBrowserRef.current?.(...args) : undefined),
    [canOpen, handleCreateBrowserRef]
  )
}
