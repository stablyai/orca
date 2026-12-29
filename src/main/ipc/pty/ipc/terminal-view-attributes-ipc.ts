import { getPtyIpc } from '../../../runtime/terminal/pty/pty-host-bindings'
import {
  getTerminalViewerColors,
  seedTerminalViewerColors,
  setDeviceThemeListener,
  setTerminalViewAttributes,
  setTerminalViewerColorsListener
} from '../../../runtime/terminal/view/terminal-view-attribute-store'
import { validateTerminalViewAttributes } from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import {
  resolveConfiguredTerminalColors,
  touchesTerminalPalette,
  type TerminalPaletteSettings
} from '../../../../shared/terminal-themes/terminal-theme-selection'
import { publishColorQueryReplyColors, publishDeviceTheme } from '../../../providers/pty/registry'
import type { PtyIpcSession } from '../session'

export function installTerminalViewAttributesIpc(
  session: Pick<PtyIpcSession, 'getSettings' | 'options' | 'store'>
): void {
  setTerminalViewerColorsListener(publishColorQueryReplyColors)
  setDeviceThemeListener(publishDeviceTheme)
  // Headless hosts can reload the saved theme without ever receiving a viewer push.
  const syncSavedColors = (settings: TerminalPaletteSettings | undefined): void => {
    if (settings) {
      seedTerminalViewerColors(
        resolveConfiguredTerminalColors(settings, session.options?.systemPrefersDark?.() ?? true)
      )
    }
  }
  syncSavedColors(session.getSettings?.())
  session.options?.onSystemThemeChanged?.(() => syncSavedColors(session.getSettings?.()))
  session.store?.onSettingsChanged?.((updates, settings) => {
    if (touchesTerminalPalette(updates)) {
      syncSavedColors(settings)
    }
  })
  const current = getTerminalViewerColors()
  if (current) {
    publishColorQueryReplyColors(current)
  }
  const ipcMain = getPtyIpc()
  ipcMain.removeAllListeners('pty:terminalViewAttributes')
  ipcMain.on('pty:terminalViewAttributes', (_event, args: unknown) => {
    // Malformed palettes would give TUIs incorrect color replies.
    const attributes = validateTerminalViewAttributes(args)
    if (attributes) {
      setTerminalViewAttributes(attributes)
    }
  })
}
