import { useAppStore } from '@/store/index'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { prefersExternalAppForFile } from '../../../../../../shared/file-access/external-app-file-preference'
import { fileHasDefaultPluginEditor } from '@/store/plugins/file-editors/plugin-custom-editors'
import type { TerminalFileOpenDeps } from './terminal-file-open-deps'

/** The user's remembered opt-in for this file's type; untrusted link text never opts itself in. */
export function isOptedInToExternalApp(filePath: string): boolean {
  return prefersExternalAppForFile(filePath, useAppStore.getState().settings?.externalAppFileTypes)
}

/**
 * Whether the remembered opt-in may act on this click: never in a paired web client, never for an
 * explicit menu destination, and never over an installed plugin editor that claims the file.
 */
export function remembersExternalAppOpen(
  deps: Pick<
    TerminalFileOpenDeps,
    'explicitDestination' | 'openInSourceGroup' | 'openInSourceGroupSurface'
  >,
  filePath: string
): boolean {
  const explicitRequest =
    deps.openInSourceGroup === true ||
    deps.openInSourceGroupSurface !== undefined ||
    deps.explicitDestination !== undefined
  return (
    !explicitRequest &&
    !isPairedWebClientWindow() &&
    isOptedInToExternalApp(filePath) &&
    !fileHasDefaultPluginEditor(filePath)
  )
}
