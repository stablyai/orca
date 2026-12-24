import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { resolveTerminalInlineImagesEnabled } from '../../../../../../shared/terminal/images/terminal-inline-images-settings'
import { terminalHasStoredInlineImages } from '@/lib/pane-manager/terminal-rendering/pane-inline-images'
import { primeTerminalImageAddon } from '@/lib/pane-manager/terminal-rendering/terminal-image-addon-loader'
import { useAppStore } from '@/store/index'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'

/** Commands for the images a rebuilt view lost; text snapshots carry only their placeholder cells. */
export async function readPlaceholderImages(pane: ManagedPane, ptyId: string): Promise<string[]> {
  if (
    isRemoteRuntimePtyId(ptyId) ||
    !resolveTerminalInlineImagesEnabled(useAppStore.getState().settings?.terminalInlineImages) ||
    terminalHasStoredInlineImages(pane.terminal)
  ) {
    return []
  }
  try {
    const commands = await window.api.pty.getPlaceholderImages(ptyId)
    if (commands.length > 0) {
      // A reloaded window replays before its image decoder has loaded.
      await primeTerminalImageAddon()
    }
    return commands
  } catch {
    return []
  }
}
