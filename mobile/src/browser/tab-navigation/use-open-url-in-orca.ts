import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { useMemo } from 'react'

/** Reports a busy creation slot synchronously so the caller can wait and retry. */
export type OpenUrlInOrca = (
  url: string,
  onBusy?: (ready: Promise<boolean>) => void
) => Promise<boolean>

export type OpenUrlInOrcaController = Pick<
  MobileSessionGroups,
  'route' | 'connection' | 'selection' | 'hostFeatures' | 'presentation'
>

/**
 * Opens a link as a browser tab in this workspace, or undefined where only the phone's browser fits.
 * A browser tab needs a connected host known to stream it in this workspace, so the sheet never
 * shows a choice that would refuse. `tappedLink`: Back from the tab returns to where it was tapped.
 */
export function useOpenUrlInOrca(
  controller: OpenUrlInOrcaController,
  tappedLink = false
): OpenUrlInOrca | undefined {
  const { handleCreateBrowserRef } = controller.selection
  const canOpen =
    controller.connection.client !== null &&
    controller.presentation.presentedConnState === 'connected' &&
    (!controller.route.isFloatingWorkspaceRoute ||
      controller.hostFeatures.browserHostSupport.floatingWorkspace) &&
    controller.hostFeatures.browserScreencastSupported === true
  return useMemo<OpenUrlInOrca | undefined>(
    () =>
      canOpen
        ? (url, onBusy) =>
            handleCreateBrowserRef.current?.(url, onBusy, tappedLink) ?? Promise.resolve(false)
        : undefined,
    [canOpen, handleCreateBrowserRef, tappedLink]
  )
}
